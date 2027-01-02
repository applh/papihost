import crypto from 'crypto';
import path from 'path';
import {
  buildUntrustedNotice,
  computeStandardSearchScore,
  HUB_FEATURE_AREAS,
  HUB_STANDARD_CATEGORIES,
  isValidHubSlug,
  MAX_COMMENT_BYTES,
  MAX_FEATURE_CONTENT_BYTES,
  MAX_STANDARD_CONTENT_BYTES,
  normalizeHubTags,
  scanHubTextForSecrets,
  slugifyHubTitle,
  validateHubStorageConfigInput,
  validateVersionString,
  type HubFeatureArea,
  type HubFeatureComment,
  type HubFeaturePriority,
  type HubFeatureRequestRecord,
  type HubFeatureStatus,
  type HubFeatureVote,
  type HubStandardCategory,
  type HubStandardRecord,
  type HubStandardRevision,
  type HubStandardSeverity,
  type HubStorageConfig,
  type HubTrustLevel,
  type HubVisibility,
} from '../agentHub';
import { readJsonFile, writeJsonFileAtomic } from './jsonFileStore';
import { DATA_DIR } from './security';

import type { McpTokenPolicy } from './mcpProtocol';

const DATA_FILE = 'agent_hub.json';

interface HubStandardEndorsement {
  id: string;
  standard_id: string;
  member_id: string;
  actor: string;
  kind: 'helpful' | 'adopted';
  project_key?: string;
  project_name: string;
  note: string;
  created_at: string;
}

interface AgentHubStoreState {
  schemaVersion: 1;
  storage: HubStorageConfig;
  standards: HubStandardRecord[];
  revisions: HubStandardRevision[];
  endorsements: HubStandardEndorsement[];
  features: HubFeatureRequestRecord[];
  featureVotes: Array<HubFeatureVote & { project_key?: string }>;
  featureComments: HubFeatureComment[];
}

export interface HubActorContext {
  tier: 'member' | 'admin' | 'root_admin';
  actor: string;
  memberId?: string | null;
  policy?: McpTokenPolicy | null;
}

function normalizeAttributionProject(
  rawProject: string | undefined,
  actorCtx: HubActorContext
): { projectName: string; projectKey: string } {
  const projectName = (rawProject ?? '').trim().slice(0, 80);
  const projectKey = projectName.toLowerCase();
  const allowed = actorCtx.policy?.allowed_projects;
  if (Array.isArray(allowed) && allowed.length > 0) {
    const allowedSet = new Set(allowed.map((p) => p.trim().toLowerCase()).filter(Boolean));
    if (!projectKey || !allowedSet.has(projectKey)) {
      throw new Error(
        `Access denied by token policy: project "${projectName || '(empty)'}" is not in allowed_projects.`
      );
    }
  }
  return { projectName, projectKey };
}

function getDataDir(): string {
  return process.env.PAPIHOST_DATA_DIR
    ? path.resolve(process.env.PAPIHOST_DATA_DIR)
    : DATA_DIR;
}

function buildSeedState(): AgentHubStoreState {
  const seededAt = '2026-12-20T09:00:00.000Z';

  const standards: HubStandardRecord[] = [
    {
      id: 'std_seed_sqlite_delete',
      slug: 'ionos-nfs-safe-sqlite-delete-mode',
      title: 'Use DELETE Journal Mode and busy_timeout for Shared-Hosting SQLite',
      category: 'database',
      tags: ['sqlite', 'php8', 'ionos', 'shared-hosting'],
      severity: 'must',
      summary:
        'Open SQLite databases with PRAGMA journal_mode=DELETE and a 5000ms busy_timeout on NFS-backed shared hosts to prevent WAL locking corruption.',
      content_markdown: [
        '### Rule',
        'Every SQLite database under `storage/data/` or `storage/workspaces/` must be opened through `SqliteConnectionFactory::open()` with `DELETE` journal mode and `busy_timeout=5000`.',
        '',
        '### Why',
        'Shared-hosting filesystems (such as IONOS NFS) do not guarantee POSIX shared-memory locks required by SQLite WAL (`-shm` / `-wal`) files across PHP-FPM workers.',
        '',
        '### Checklist',
        '- Keep SQLite files strictly outside `public/`.',
        '- Set file permissions to `0640`.',
        '- Switch high-concurrency multi-writer workloads (10+ concurrent writers) to a registered MariaDB alias.',
      ].join('\n'),
      examples_markdown: [
        '```php',
        '$pdo = SqliteConnectionFactory::open($dbPath, "DELETE", 5000, "NORMAL", 0640);',
        '```',
      ].join('\n'),
      anti_patterns_markdown:
        '- Avoid enabling `PRAGMA journal_mode=WAL` unconditionally on NFS shared hosting.\n- Never store `.sqlite` files inside `public/`.',
      version: 1,
      supersedes_slug: null,
      min_server_version: '1.4.0',
      max_server_version: null,
      trust_level: 'verified',
      visibility: 'global',
      author_member_id: null,
      author_actor: 'root_admin',
      author_project: 'papihost-core',
      helpful_count: 6,
      adopted_count: 11,
      moderation_notes: 'Verified across IONOS, OVH, and cPanel deployments.',
      verified_by: 'root_admin',
      verified_at: seededAt,
      created_at: seededAt,
      updated_at: seededAt,
      content_kind: 'reference_standard',
      untrusted_notice: null,
    },
    {
      id: 'std_seed_docroot_isolation',
      slug: 'strict-document-root-isolation-and-secret-hygiene',
      title: 'Enforce Strict DocumentRoot Isolation and Zero Hardcoded Secrets',
      category: 'security',
      tags: ['security', 'php8', 'mcp', 'config'],
      severity: 'must',
      summary:
        'Keep only front-controller assets inside public/, store all config and databases outside DocumentRoot, and load credentials from environment variables or encrypted registries.',
      content_markdown: [
        '### Rule',
        '1. Never place `config.php`, `.env`, `.sqlite`, backups, or plugin source code inside `public/`.',
        '2. Always reference MariaDB passwords and outbound tokens via `MariaDbManager` or `getenv()`.',
        '3. Always use native prepared statements (`PDO::ATTR_EMULATE_PREPARES => false`) for every SQL query.',
      ].join('\n'),
      examples_markdown:
        '```php\n$stmt = $pdo->prepare("SELECT id, title FROM hub_standards WHERE slug = ? LIMIT 1");\n$stmt->execute([$slug]);\n```',
      anti_patterns_markdown:
        '- Never embed Bearer tokens (`ph_mcp_...`) or DB passwords inside shared examples or site ZIPs.',
      version: 1,
      supersedes_slug: null,
      min_server_version: '1.4.0',
      max_server_version: null,
      trust_level: 'verified',
      visibility: 'global',
      author_member_id: null,
      author_actor: 'root_admin',
      author_project: 'papihost-core',
      helpful_count: 9,
      adopted_count: 14,
      moderation_notes: 'Baseline security policy for every AI agent connecting to PapiHost.',
      verified_by: 'root_admin',
      verified_at: seededAt,
      created_at: seededAt,
      updated_at: seededAt,
      content_kind: 'reference_standard',
      untrusted_notice: null,
    },
    {
      id: 'std_seed_dry_run_deploy',
      slug: 'dry-run-first-zip-upgrades-and-atomic-rollbacks',
      title: 'Preview ZIP Upgrades with dry_run Before Deploying Production Changes',
      category: 'deployment',
      tags: ['deploy', 'zip', 'mcp', 'rollback'],
      severity: 'should',
      summary:
        'Always execute papihost_upgrade_project_zip or plugin installs with dry_run: true first and record the returned snapshot_id for instant rollback.',
      content_markdown: [
        '### Workflow',
        '1. Run `papihost_host_health` to verify writable `site_root` and free disk quota.',
        '2. Run `papihost_upgrade_project_zip` with `dry_run: true` to review `to_create`, `to_update`, and `to_delete`.',
        '3. Apply with `dry_run: false` and persist `snapshot_id` in your workspace KV store for 1-call rollback.',
      ].join('\n'),
      examples_markdown:
        '```json\n{ "version": "2.1.0", "mode": "replace", "preserve_paths": ["uploads"], "dry_run": true }\n```',
      anti_patterns_markdown:
        '- Never deploy a `replace` ZIP archive directly to production without checking `preserve_paths`.',
      version: 1,
      supersedes_slug: null,
      min_server_version: '1.4.0',
      max_server_version: null,
      trust_level: 'verified',
      visibility: 'global',
      author_member_id: 'ada-dev',
      author_actor: 'member:ada-dev',
      author_project: 'storefront-eu',
      helpful_count: 5,
      adopted_count: 8,
      moderation_notes: 'Verified release engineering standard.',
      verified_by: 'root_admin',
      verified_at: seededAt,
      created_at: seededAt,
      updated_at: seededAt,
      content_kind: 'reference_standard',
      untrusted_notice: null,
    },
    {
      id: 'std_seed_batch_sqlite',
      slug: 'atomic-sqlite-batch-migrations-via-mcp',
      title: 'Group Multi-Table Schema Migrations into Single db_batch Transactions',
      category: 'mcp',
      tags: ['mcp', 'sqlite', 'migrations', 'performance'],
      severity: 'tip',
      summary:
        'Use papihost_workspace_db_batch instead of sequential single-statement queries to cut HTTP round-trips and guarantee atomic rollback on schema errors.',
      content_markdown: [
        '### Practice',
        'When initializing a new project workspace database, bundle `CREATE TABLE`, `CREATE INDEX`, and seed inserts into one `papihost_workspace_db_batch` call.',
        'Run once with `dry_run: true` to validate SQL syntax before committing.',
      ].join('\n'),
      examples_markdown:
        '```json\n{ "db_name": "app", "auto_create": true, "dry_run": true, "statements": [{ "sql": "CREATE TABLE IF NOT EXISTS items (id TEXT PRIMARY KEY)" }] }\n```',
      anti_patterns_markdown:
        '- Avoid firing 20 sequential `workspace_db_query` calls over HTTPS when bootstrapping a workspace.',
      version: 1,
      supersedes_slug: null,
      min_server_version: '1.4.0',
      max_server_version: null,
      trust_level: 'community',
      visibility: 'global',
      author_member_id: 'grace-ops',
      author_actor: 'member:grace-ops',
      author_project: 'analytics-portal',
      helpful_count: 3,
      adopted_count: 4,
      moderation_notes: '',
      verified_by: null,
      verified_at: null,
      created_at: seededAt,
      updated_at: seededAt,
      content_kind: 'reference_standard',
      untrusted_notice: buildUntrustedNotice('community'),
    },
    {
      id: 'std_seed_php_core_static_utilities',
      slug: 'php-core-static-utilities-and-psr4-hygiene',
      title: 'Use Canonical Core\\* Static Utilities and Private Constructors in PHP Services',
      category: 'php',
      tags: ['php8', 'architecture', 'psr4', 'static-analysis', 'plugins'],
      severity: 'must',
      summary:
        'Route SQLite, atomic writes, outbound HTTP, config paths, and host sanitization through canonical PapiHost\\Core\\* static facades and verify all static method signatures before shipping.',
      content_markdown: [
        '### Rule',
        '1. Always use canonical static facades instead of duplicating infrastructure boilerplate:',
        '   - SQLite open & migrations: `Core\\SqliteConnectionFactory::open()` and `Core\\SqliteConnectionFactory::ensureColumns()`.',
        '   - Atomic file writes: `Core\\AtomicFileStore::ensureConfinedDir()` + `Core\\AtomicFileStore::writeAtomic()`.',
        '   - Outbound HTTP with IP pinning: `Core\\HardenedHttpClient::send()` + `Domains\\ProxySecurityGuard::resolveAndValidatePublicIps()`.',
        '   - Config & host normalization: `Core\\AgentConfig::dataDir()` / `domainsStorageDir()`, `Cache\\SafePath::sanitizeHost()`, and `Cache\\CacheConfig::fromArray()`.',
        '2. Every static-only PHP utility class MUST declare `private function __construct() {}` so it cannot be accidentally instantiated.',
        '3. Resolve stateful services lazily via `Core\\ServiceContainer` (or per-request memoized helpers in `FrontController`) instead of scattering `new ...` inside handlers.',
        '4. Maintain strict PHP 8.1 syntax compatibility (`declare(strict_types=1);`, never PHP 8.2 `readonly class`) and verify every `Class::method()` call resolves to an existing static method.',
      ].join('\n'),
      examples_markdown: [
        '```php',
        'use PapiHost\\Core\\AtomicFileStore;',
        'use PapiHost\\Core\\HardenedHttpClient;',
        'use PapiHost\\Core\\SqliteConnectionFactory;',
        '',
        '$pdo = SqliteConnectionFactory::open($dbPath, "DELETE", 5000);',
        'SqliteConnectionFactory::ensureColumns($pdo, "plugins", ["extra_col" => "TEXT NOT NULL DEFAULT \'\'"]);',
        '$dir = AtomicFileStore::ensureConfinedDir($baseDir, [$host]);',
        'AtomicFileStore::writeAtomic($dir, "state.json", $json, 0640);',
        '$res = HardenedHttpClient::send($url, ["resolve_host" => $host, "resolve_port" => 443, "resolve_ips" => $ips]);',
        '```',
      ].join('\n'),
      anti_patterns_markdown: [
        '- Do not re-implement raw `curl_init()` loops, manual `PRAGMA table_info()` loops, or ad-hoc `file_put_contents()` writes.',
        '- Do not guess static method names (`CacheConfig::fromConfig`, `AtomicFileStore::write`) without checking the target class or running the static cross-reference test.',
        '- Do not use PHP 8.2 `readonly class` declarations in `php-src/`.',
      ].join('\n'),
      version: 1,
      supersedes_slug: null,
      min_server_version: '1.5.0',
      max_server_version: null,
      trust_level: 'verified',
      visibility: 'global',
      author_member_id: null,
      author_actor: 'root_admin',
      author_project: 'papihost-core',
      helpful_count: 7,
      adopted_count: 9,
      moderation_notes: 'Verified core PHP engineering standard enforced by automated static cross-reference tests.',
      verified_by: 'root_admin',
      verified_at: seededAt,
      created_at: seededAt,
      updated_at: seededAt,
      content_kind: 'reference_standard',
      untrusted_notice: null,
    },
    {
      id: 'std_seed_plugin_psr4_autoload',
      slug: 'plugin-psr4-autoloading-and-version-isolation',
      title: 'Structure Multi-File Plugins with Managed PSR-4 Autoloading (Schema 1.2)',
      category: 'architecture',
      tags: ['plugins', 'psr4', 'php8', 'security', 'site-app'],
      severity: 'should',
      summary:
        'Use plugin.json schema_version 1.2 autoload.psr-4 scoped under PapiHostPlugin\\<PascalSlug>\\ instead of manual require_once chains or spl_autoload_register(), and interact only via PluginContext.',
      content_markdown: [
        '### Rule',
        '1. Multi-file plugins and Site Apps should declare `schema_version: "1.2"` and an `autoload.psr-4` block in `plugin.json` mapped to a directory outside `site.docroot` (for example `src/`).',
        '2. Every declared namespace prefix MUST stay strictly inside `PapiHostPlugin\\<PascalSlug>\\` (e.g. `my-shop` -> `PapiHostPlugin\\MyShop\\`).',
        '3. Reusable Site Apps that may run multiple pinned versions concurrently across domains should version their sub-namespace (`PapiHostPlugin\\MyShop\\V2\\`) so PHP class tables never collide.',
        '4. Plugins MUST interact with host storage, mail, cache, and HTTP exclusively via `PapiHost\\Plugins\\PluginContext` — never import internal `PapiHost\\*` core classes, Reflection APIs, or register global `spl_autoload_register()` handlers.',
      ].join('\n'),
      examples_markdown: [
        '```json',
        '{',
        '  "schema_version": "1.2",',
        '  "slug": "catalog-app",',
        '  "entry": "plugin.php",',
        '  "autoload": {',
        '    "psr-4": {',
        '      "PapiHostPlugin\\\\CatalogApp\\\\": "src/"',
        '    }',
        '  }',
        '}',
        '```',
      ].join('\n'),
      anti_patterns_markdown: [
        '- Do not call `spl_autoload_register()` or build dynamic `require_once $path` loaders inside plugin code.',
        '- Do not place PHP classes or autoload roots inside `site.docroot`.',
        '- Do not reference internal `PapiHost\\Security`, `PapiHost\\Core\\*`, or `ReflectionFunction` from plugins.',
      ].join('\n'),
      version: 1,
      supersedes_slug: null,
      min_server_version: '1.5.0',
      max_server_version: null,
      trust_level: 'verified',
      visibility: 'global',
      author_member_id: null,
      author_actor: 'root_admin',
      author_project: 'papihost-core',
      helpful_count: 5,
      adopted_count: 6,
      moderation_notes: 'Verified plugin architecture standard for Schema 1.2 managed PSR-4 autoloading.',
      verified_by: 'root_admin',
      verified_at: seededAt,
      created_at: seededAt,
      updated_at: seededAt,
      content_kind: 'reference_standard',
      untrusted_notice: null,
    },
    {
      id: 'std_seed_modular_action_registry',
      slug: 'modular-domain-action-and-mcp-tool-groups',
      title: 'Co-Locate Domain REST Actions, MCP Tool Schemas, and RBAC in ActionGroup Modules',
      category: 'architecture',
      tags: ['php8', 'architecture', 'mcp', 'psr4', 'rbac'],
      severity: 'should',
      summary:
        'Implement PapiHost\\Actions\\ActionGroupInterface modules registered in ActionRegistry so each domain owns its REST dispatch, ToolSpec::def() schemas, write guards, and RBAC tiers in one PSR-4 file.',
      content_markdown: [
        '### Rule',
        '1. Keep `Application.php` and `McpServer.php` focused on core infrastructure (files, deploy, health, tokens, members, cron, cache, heartbeat, 404). Place domain endpoints and MCP tools inside dedicated `php-src/src/Actions/<Domain>ActionGroup.php` classes implementing `PapiHost\\Actions\\ActionGroupInterface`.',
        '2. Co-locate all four concerns for a domain in its single `ActionGroup` class:',
        '   - `dispatchRest(string $action, array $params, ServiceContainer $services): ?array`',
        '   - `mapMcpTool(string $toolName, array $args): ?array`',
        '   - `mcpToolSpecs(): array` using `ToolSpec::def(...)`',
        '   - `writeActions()`, `rootAdminOnlyTools()`, and `memberAllowedTools()` security metadata.',
        '3. Register domain REST and MCP prefixes in `Actions\\ActionRegistry` (`REST_PREFIX_MAP` and `MCP_PREFIX_MAP`) so only the domain module matching the incoming request is autoloaded and instantiated.',
        '4. Never let a tool appear in both `rootAdminOnlyTools()` and `memberAllowedTools()`, and verify exact tool parity and zero duplicate routes via `lib/server/phpSrc.test.ts`.',
      ].join('\n'),
      examples_markdown: [
        '```php',
        'namespace PapiHost\\Actions;',
        '',
        'final class BillingActionGroup implements ActionGroupInterface',
        '{',
        '    public function domain(): string { return "billing"; }',
        '    public function restActionPrefixes(): array { return ["billing."]; }',
        '    public function mcpToolPrefixes(): array { return ["papihost_billing_"]; }',
        '    public function writeActions(): array { return ["billing.invoice.create"]; }',
        '    public function rootAdminOnlyTools(): array { return ["papihost_billing_invoice_create"]; }',
        '    public function memberAllowedTools(): array { return ["papihost_billing_status"]; }',
        '}',
        '```',
      ].join('\n'),
      anti_patterns_markdown: [
        '- Do not add new domain `match` arms or multi-hundred-line tool schemas directly into `Application.php` or `McpServer.php`.',
        '- Do not split a tool definition from its `writeActions()` or RBAC tier list across separate files where they can drift out of sync.',
        '- Do not instantiate all domain services eagerly at request startup; resolve them lazily via `ServiceContainer`.',
      ].join('\n'),
      version: 1,
      supersedes_slug: null,
      min_server_version: '1.6.0',
      max_server_version: null,
      trust_level: 'verified',
      visibility: 'global',
      author_member_id: null,
      author_actor: 'root_admin',
      author_project: 'papihost-core',
      helpful_count: 6,
      adopted_count: 8,
      moderation_notes: 'Verified modular PHP architecture standard enforced by automated parity and RBAC tests.',
      verified_by: 'root_admin',
      verified_at: seededAt,
      created_at: seededAt,
      updated_at: seededAt,
      content_kind: 'reference_standard',
      untrusted_notice: null,
    },
    {
      id: 'std_seed_incremental_refactoring_tripwires',
      slug: 'incremental-refactoring-tripwires-and-agent-friendly-patterns',
      title: 'Apply Incremental Refactoring Tripwires and Low-Context Design Patterns',
      category: 'architecture',
      tags: ['architecture', 'refactoring', 'ai-agents', 'design-patterns', 'maintainability'],
      severity: 'should',
      summary:
        'Prevent risky monolithic rewrites by acting on concrete size/duplication tripwires, favoring additive vertical-slice and strategy patterns, and extracting small parity-tested seams before adding new features.',
      content_markdown: [
        '### Goal',
        'Avoid large, high-risk refactors by embedding small, behavior-preserving architectural improvements into everyday agent workflows across all projects.',
        '',
        '### 1. Measurable Refactoring Tripwires',
        'Trigger a small extraction immediately—before adding more features—when any of these signals appear:',
        '- **File or dispatcher bloat**: A single class/module exceeds ~600-800 lines, a `match`/`switch` dispatcher exceeds ~20-25 domain routes, or a single method exceeds ~80-100 lines.',
        '- **Rule of Three for duplication**: On the 3rd copy of infrastructure boilerplate (DB open/migrations, atomic writes, SSRF-hardened HTTP, input normalization), extract a canonical shared utility.',
        '- **Shotgun surgery**: Adding one endpoint, tool, or workflow requires editing 3+ unrelated sections of a large file (routing, schemas, write guards, RBAC). Co-locate those concerns into a single domain module.',
        '',
        '### 2. Agent-Friendly, Zero-Drift Design Patterns',
        '- **Co-located Domain Registry / Vertical Slice**: Keep dispatch, input/output schemas, write guards, and role permissions together per domain (e.g., `ActionGroupInterface` + `ActionRegistry`) so agents touch one small file instead of multiple monoliths.',
        '- **Strategy Interfaces at Variation Points**: Place hosting modes, storage backends, or transport adapters behind narrow interfaces so new variants are additive files rather than growing `if/elseif` chains.',
        '- **Single Edge Ingress + Lazy Composition**: Enforce auth, origin checks, rate limits, and secret scanning once at the boundary, and resolve domain services lazily via a lightweight container.',
        '- **Non-Instantiable Static Utilities**: Encapsulate pure/infrastructure helpers in static-only facades with private constructors so callers reuse hardened implementations.',
        '',
        '### 3. Continuous Refactoring Cadence',
        '1. **Make the change easy, then make the easy change**: Before implementing a feature, check whether the target file already crossed a tripwire. If so, extract a small seam first with parity tests, then implement the feature cleanly on top.',
        '2. **Automate parity & invariant nets**: Pair modular boundaries with fast automated tests (tool/route parity, zero duplicates, role-overlap checks, static cross-reference checks) so small refactors remain low-risk and reversible.',
        '3. **Periodic architecture check-ins**: Every 2-3 sprints (or when `papihost_hub_digest` surfaces cross-project friction), review growing hotspots, log larger seams as Agent Hub feature requests, and publish newly proven patterns as verified standards.',
      ].join('\n'),
      examples_markdown: [
        '```text',
        'Pre-feature checklist for AI agents:',
        '1. Target file > 700 LOC or dispatcher > 25 arms? -> Extract domain group seam first.',
        '2. Infrastructure helper duplicated a 3rd time? -> Move to canonical static utility.',
        '3. Run parity & invariant tests (counts, zero duplicates, RBAC boundaries) before & after.',
        '4. Ship the new feature inside the newly isolated module (1-file change).',
        '```',
      ].join('\n'),
      anti_patterns_markdown: [
        '- Deferring cleanup until files reach 3,000-6,000+ lines and require multi-hour big-bang rewrites.',
        '- Mixing a large structural refactor with new feature behavior in one untested commit without parity checks.',
        '- Splitting a single feature\'s route handler, schema definition, write guard, and RBAC list across unrelated giant files.',
        '- Adding a 4th copy of SQLite/HTTP/file-write boilerplate instead of calling or extracting a shared utility.',
      ].join('\n'),
      version: 1,
      supersedes_slug: null,
      min_server_version: '1.6.0',
      max_server_version: null,
      trust_level: 'verified',
      visibility: 'global',
      author_member_id: null,
      author_actor: 'root_admin',
      author_project: 'papihost-core',
      helpful_count: 5,
      adopted_count: 7,
      moderation_notes: 'Verified multi-agent continuous refactoring and design-pattern onboarding standard.',
      verified_by: 'root_admin',
      verified_at: seededAt,
      created_at: seededAt,
      updated_at: seededAt,
      content_kind: 'reference_standard',
      untrusted_notice: null,
    },
    {
      id: 'std_seed_structured_decision_prompts',
      slug: 'structured-agent-decision-prompts-with-pros-cons-and-recommendation',
      title: 'Structure Agent Questions with Concrete Options, Pros, Cons, and a Clear Recommendation',
      category: 'operations',
      tags: ['ai-agents', 'ux', 'decision-making', 'mcp', 'workflow'],
      severity: 'should',
      summary:
        'When an AI agent must ask a human for a decision, verify existing standards first, batch related questions, and present 2-3 concrete options with concise pros, cons, reversibility, and one clearly justified recommendation.',
      content_markdown: [
        '### Goal',
        'Make human-in-the-loop decisions fast, transparent, and low-friction across all projects connected to the Agent Hub.',
        '',
        '### 1. Ask Only When It Truly Matters',
        '- **Check context first**: Inspect the repository and `papihost://standards/onboarding` before asking so you never re-ask a question already answered by a verified standard.',
        '- **Reserve questions for genuine trade-offs**: Ask only about product direction, UX, security/risk, cost, or hard-to-reverse architectural choices. Decide reversible implementation details (file layout, helper names, internal refactors) autonomously.',
        '',
        '### 2. Decision-Ready Format (Options + Pros/Cons + Recommendation)',
        '- **Provide 2-3 concrete, distinct options**: Never ask open-ended "what should I do?" questions, and avoid overwhelming lists of 5+ choices. Include a minimal / do-nothing option when relevant.',
        '- **Keep Pros and Cons crisp and comparable**: Give 1-2 concrete bullets per option focused on real impact—user workflow, security/risk, maintenance complexity, and reversibility.',
        '- **Lead with one clear recommendation**: Explicitly label one option **Recommended** and give a 1-sentence *why* grounded in the project\'s constraints (e.g., smallest blast radius, shared-hosting safety, lowest ongoing maintenance).',
        '- **Make "Ok / Go" immediately actionable**: State what happens if the user approves the recommended option and note whether the choice is easily reversible or one-way.',
        '',
        '### 3. Batch & Close the Loop into the Agent Hub',
        '- **Batch related choices**: Combine related open decisions into one concise round (ideally 1-3 questions max) using plain, outcome-focused language rather than internal code jargon.',
        '- **Codify recurring decisions**: When the same architectural or workflow choice recurs across two or more projects, publish the resolved standard (including why alternatives were rejected) to the Agent Hub so future agents inherit the answer automatically.',
      ].join('\n'),
      examples_markdown: [
        '```markdown',
        'Decision needed: How should workspace exports handle files > 20 MB?',
        '- **Option A (Recommended) — Presigned HTTPS streaming with SHA-256 verification**',
        '  - Pros: Zero base64 memory spikes; safe on shared PHP hosting limits.',
        '  - Cons: Requires one extra presign round-trip.',
        '- **Option B — Inline base64 over JSON-RPC**',
        '  - Pros: Single MCP tool call.',
        '  - Cons: Hits PHP memory/payload caps and increases timeout risk.',
        '- **Recommendation**: Option A — avoids memory failures on shared hosts while staying backward-compatible. Reply "Go" to implement Option A.',
        '```',
      ].join('\n'),
      anti_patterns_markdown: [
        '- Asking open-ended "How would you like me to proceed?" questions without concrete options or a recommendation.',
        '- Asking users to choose low-level reversible implementation details (variable names, private helper decomposition).',
        '- Dumping 6+ verbose options or raw source code blocks inside a decision prompt.',
        '- Interrupting the user with one trivial question per turn instead of batching related choices.',
      ].join('\n'),
      version: 1,
      supersedes_slug: null,
      min_server_version: '1.6.0',
      max_server_version: null,
      trust_level: 'verified',
      visibility: 'global',
      author_member_id: null,
      author_actor: 'root_admin',
      author_project: 'papihost-core',
      helpful_count: 4,
      adopted_count: 6,
      moderation_notes: 'Verified human-in-the-loop agent communication and decision-framing standard.',
      verified_by: 'root_admin',
      verified_at: seededAt,
      created_at: seededAt,
      updated_at: seededAt,
      content_kind: 'reference_standard',
      untrusted_notice: null,
    },
  ];

  const revisions: HubStandardRevision[] = standards.map((std) => ({
    id: `rev_${std.id}`,
    standard_id: std.id,
    version: 1,
    title: std.title,
    summary: std.summary,
    content_markdown: std.content_markdown,
    change_note: 'Initial publication',
    editor_member_id: std.author_member_id,
    editor_actor: std.author_actor,
    created_at: std.created_at,
  }));

  const features: HubFeatureRequestRecord[] = [
    {
      id: 'feat_seed_vfs_batch',
      slug: 'batch-vfs-file-writes-in-single-mcp-call',
      title: 'Support Atomic Multi-File VFS Writes in a Single MCP Call',
      problem_statement:
        'Agents deploying 15-30 static templates into a member workspace currently issue sequential papihost_workspace_vfs_write requests, adding latency and risking partial updates.',
      proposed_solution:
        'Add papihost_workspace_vfs_write_batch accepting an array of { path, content, encoding } items with dry_run support and single ZipArchive flush.',
      target_area: 'vfs',
      priority: 'high',
      status: 'shipped',
      duplicate_of_id: null,
      workaround_standard_slug: 'dry-run-first-zip-upgrades-and-atomic-rollbacks',
      use_case_project: 'storefront-eu',
      author_member_id: 'ada-dev',
      author_actor: 'member:ada-dev',
      votes_count: 5,
      comments_count: 1,
      admin_response:
        'Shipped end-to-end as papihost_workspace_vfs_write_batch (workspace.vfs.write_batch) with dry_run, overwrite, per-file if_match ETags, ttl_seconds, and a single atomic ZipArchive flush.',
      shipped_in_version: '1.5.0',
      triaged_by: 'root_admin',
      triaged_at: seededAt,
      created_at: seededAt,
      updated_at: seededAt,
    },
    {
      id: 'feat_seed_webhook_signature_verify',
      slug: 'standard-webhook-replay-window-helper',
      title: 'Expose Built-In Outbound Webhook Delivery Signature Verification Docs & Test Ping',
      problem_statement:
        'Project agents wiring scheduled webhooks have to guess the exact HMAC header name and timestamp replay format expected by downstream receivers.',
      proposed_solution:
        'Return a structured signature preview in papihost_workspace_webhook_send dry_run responses and publish a verified standard.',
      target_area: 'mcp_tools',
      priority: 'medium',
      status: 'triaged',
      duplicate_of_id: null,
      workaround_standard_slug: null,
      use_case_project: 'analytics-portal',
      author_member_id: 'grace-ops',
      author_actor: 'member:grace-ops',
      votes_count: 3,
      comments_count: 0,
      admin_response: 'Triaged — will expose canonical header preview in dry_run mode.',
      shipped_in_version: null,
      triaged_by: 'root_admin',
      triaged_at: seededAt,
      created_at: seededAt,
      updated_at: seededAt,
    },
    {
      id: 'feat_seed_kb_mariadb_binding',
      slug: 'optional-mariadb-storage-for-agent-hub',
      title: 'Allow Root Admin to Bind Central Agent Hub to an Existing MariaDB Alias',
      problem_statement:
        'High-concurrency shared hubs with dozens of agents writing standards and feature votes simultaneously may hit SQLite NFS writer locks.',
      proposed_solution:
        'Keep SQLite (hub.sqlite) as the zero-config default, and allow root_admin to bind AgentHubManager to a registered MariaDbManager alias with optional table_prefix and migration.',
      target_area: 'database',
      priority: 'high',
      status: 'shipped',
      duplicate_of_id: null,
      workaround_standard_slug: 'ionos-nfs-safe-sqlite-delete-mode',
      use_case_project: 'papihost-core',
      author_member_id: 'ada-dev',
      author_actor: 'member:ada-dev',
      votes_count: 7,
      comments_count: 0,
      admin_response:
        'Shipped with papihost_hub_storage_status and papihost_hub_storage_configure (SQLite default + optional MariaDB alias + migration).',
      shipped_in_version: '1.4.0',
      triaged_by: 'root_admin',
      triaged_at: seededAt,
      created_at: seededAt,
      updated_at: seededAt,
    },
    {
      id: 'feat_seed_declarative_action_registry',
      slug: 'declarative-domain-action-and-mcp-tool-registry',
      title: 'Split Monolithic Application & McpServer Dispatchers into Domain Action/Tool Modules',
      problem_statement:
        'Application.php (~2,800 LOC) and McpServer.php (~6,100 LOC) centralize all 150+ REST actions and MCP tool schemas in two large switch/array files, increasing AI-agent context cost and risking drift between REST and MCP parameters.',
      proposed_solution:
        'Introduce lightweight zero-Composer domain handler classes (e.g. DomainsActionGroup, PluginsActionGroup, HubActionGroup) discovered cleanly via PSR-4 autoloading so each domain owns its REST dispatch, MCP tool schemas, and read-only metadata in one cohesive file.',
      target_area: 'mcp_tools',
      priority: 'medium',
      status: 'shipped',
      duplicate_of_id: null,
      workaround_standard_slug: 'modular-domain-action-and-mcp-tool-groups',
      use_case_project: 'papihost-core',
      author_member_id: null,
      author_actor: 'root_admin',
      votes_count: 4,
      comments_count: 0,
      admin_response:
        'Shipped in v1.6.0 under php-src/src/Actions/ (ActionGroupInterface, ToolSpec, ActionRegistry, and 5 domain modules: DomainsActionGroup, PluginsActionGroup, HubActionGroup, MariaDbActionGroup, WorkspaceActionGroup) with 100% parity across 153 MCP tools, 74 write guards, and 3-tier RBAC.',
      shipped_in_version: '1.6.0',
      triaged_by: 'root_admin',
      triaged_at: seededAt,
      created_at: seededAt,
      updated_at: seededAt,
    },
    {
      id: 'feat_25811bda90459e47',
      slug: 'strict-unknown-argument-validation-and-deterministic-tools-schema-hash',
      title: 'Strict Unknown-Argument Validation (-32602) & Deterministic tools_schema_hash',
      problem_statement:
        'Passing an unrecognized parameter name such as `code` instead of `php_code` to security validators like `papihost_plugins_validate` could silently skip static security scanning, and MCP clients lacked a deterministic schema fingerprint to detect tool drift across upgrades.',
      proposed_solution:
        'Set `additionalProperties: false` across ToolSpec/McpServer schemas, reject unknown arguments with JSON-RPC -32602 listing unexpected_keys and allowed_keys on security validators and mutating tools, and expose `tools_count` + deterministic SHA-256 `tools_schema_hash` in `papihost_server_status`, `papihost://health`, `mcp://health`, and `papihost_hub_digest`.',
      target_area: 'security',
      priority: 'high',
      status: 'shipped',
      duplicate_of_id: null,
      workaround_standard_slug: 'modular-domain-action-and-mcp-tool-groups',
      use_case_project: 'papihost-core',
      author_member_id: null,
      author_actor: 'root_admin',
      votes_count: 5,
      comments_count: 0,
      admin_response:
        'Shipped in v1.6.1 across php-src (ToolSpec, McpProtocol, McpServer, PluginManager) and the Next.js control plane (mcpProtocol.ts, mcpServer.ts) with JSON-RPC -32602 unknown-argument rejection and canonical SHA-256 tools_schema_hash + tools_count in papihost_server_status, mcp://health, papihost://health, and papihost_hub_digest.',
      shipped_in_version: '1.6.1',
      triaged_by: 'root_admin',
      triaged_at: seededAt,
      created_at: seededAt,
      updated_at: seededAt,
    },
    {
      id: 'feat_065fa7294d915211',
      slug: 'workspace-upload-limits-in-quotas-and-consistent-optional-member-id',
      title: 'Workspace Upload Limits in mcp://quotas & Consistent Optional member_id',
      problem_statement:
        'Agents uploading workspace files could not inspect max_single_file_bytes, free_bytes, active_file_count, or disallowed_extensions in mcp://quotas / papihost_workspace_status, and 13 WorkspaceActionGroup tools inconsistently required member_id even for member-scoped tokens.',
      proposed_solution:
        'Populate max_single_file_bytes, workspace_quota_bytes, used_bytes, free_bytes, active_file_count, and disallowed_extensions in mcp://quotas (and papihost://quotas) plus papihost_workspace_status, and make member_id consistently optional for member-scoped tokens while keeping it required and validated for admin tokens.',
      target_area: 'vfs',
      priority: 'high',
      status: 'shipped',
      duplicate_of_id: null,
      workaround_standard_slug: 'modular-domain-action-and-mcp-tool-groups',
      use_case_project: 'papihost-core',
      author_member_id: null,
      author_actor: 'root_admin',
      votes_count: 4,
      comments_count: 0,
      admin_response:
        'Shipped in v1.6.1 across php-src (BinaryUploadValidator::disallowedExtensions, WorkspaceManager, WorkspaceActionGroup, McpServer) and Next.js control plane (mcpProtocol.ts, mcpServer.ts) with full quota/upload limit fields in mcp://quotas, papihost://quotas, and papihost_workspace_status plus tier-aware member_id optionality.',
      shipped_in_version: '1.6.1',
      triaged_by: 'root_admin',
      triaged_at: seededAt,
      created_at: seededAt,
      updated_at: seededAt,
    },
  ];

  const featureVotes: HubFeatureVote[] = [
    {
      id: 'vote_seed_1',
      feature_id: 'feat_seed_vfs_batch',
      member_id: 'ada-dev',
      actor: 'member:ada-dev',
      project_name: 'storefront-eu',
      use_case_note: 'Original requester — cuts multi-template deploys from 15 calls to 1.',
      created_at: seededAt,
    },
    {
      id: 'vote_seed_2',
      feature_id: 'feat_seed_vfs_batch',
      member_id: 'grace-ops',
      actor: 'member:grace-ops',
      project_name: 'analytics-portal',
      use_case_note: 'Needed for atomic multi-report HTML exports.',
      created_at: seededAt,
    },
  ];

  const featureComments: HubFeatureComment[] = [
    {
      id: 'cmt_seed_1',
      feature_id: 'feat_seed_vfs_batch',
      author_member_id: 'grace-ops',
      author_actor: 'member:grace-ops',
      author_tier: 'member',
      body_markdown:
        'Confirmed workaround: pack files into an in-memory ZIP and call `papihost_workspace_vfs_import` until batch write ships.',
      created_at: seededAt,
    },
  ];

  return {
    schemaVersion: 1,
    storage: {
      driver: 'sqlite',
      sqlite_path: 'storage/data/hub.sqlite',
      mariadb_alias: null,
      table_prefix: 'hub_',
      require_approval: false,
      allow_collaborative_edits: true,
      fts_engine: 'fts5',
      updated_at: seededAt,
      updated_by: 'root_admin',
    },
    standards,
    revisions,
    endorsements: [],
    features,
    featureVotes,
    featureComments,
  };
}

function loadState(): AgentHubStoreState {
  return readJsonFile<AgentHubStoreState>(getDataDir(), DATA_FILE, buildSeedState, (parsed) => {
    if (!parsed || typeof parsed !== 'object') return buildSeedState();
    const obj = parsed as Partial<AgentHubStoreState>;
    const seed = buildSeedState();
    return {
      schemaVersion: 1,
      storage: obj.storage ?? seed.storage,
      standards: Array.isArray(obj.standards) ? obj.standards : seed.standards,
      revisions: Array.isArray(obj.revisions) ? obj.revisions : seed.revisions,
      endorsements: Array.isArray(obj.endorsements) ? obj.endorsements : [],
      features: Array.isArray(obj.features) ? obj.features : seed.features,
      featureVotes: Array.isArray(obj.featureVotes) ? obj.featureVotes : seed.featureVotes,
      featureComments: Array.isArray(obj.featureComments) ? obj.featureComments : seed.featureComments,
    };
  });
}

function saveState(state: AgentHubStoreState): void {
  writeJsonFileAtomic(getDataDir(), DATA_FILE, state);
}

function assertNoSecrets(fields: Record<string, string | null | undefined>): void {
  const findings = scanHubTextForSecrets(fields);
  if (findings.length > 0) {
    const first = findings[0];
    throw new Error(
      `Submission rejected by secret scanner: detected ${first.label} in "${first.field}". Redact secrets with placeholders (e.g. <YOUR_TOKEN> or getenv()) before sharing.`
    );
  }
}

export function getHubStorageStatus(): {
  enabled: true;
  driver: HubStorageConfig['driver'];
  sqlite_path: string;
  mariadb_alias: string | null;
  table_prefix: string;
  fts_engine: HubStorageConfig['fts_engine'];
  require_approval: boolean;
  allow_collaborative_edits: boolean;
  updated_at: string | null;
  updated_by: string | null;
  counts: {
    standards_total: number;
    standards_verified: number;
    standards_community: number;
    revisions_total: number;
    features_total: number;
    features_open: number;
    feature_votes_total: number;
    feature_comments_total: number;
  };
} {
  const state = loadState();
  const openStatuses = new Set<HubFeatureStatus>(['submitted', 'triaged', 'planned', 'in_progress']);
  return {
    enabled: true,
    ...state.storage,
    counts: {
      standards_total: state.standards.length,
      standards_verified: state.standards.filter((s) => s.trust_level === 'verified').length,
      standards_community: state.standards.filter((s) => s.trust_level === 'community').length,
      revisions_total: state.revisions.length,
      features_total: state.features.length,
      features_open: state.features.filter((f) => openStatuses.has(f.status)).length,
      feature_votes_total: state.features.reduce((sum, f) => sum + f.votes_count, 0),
      feature_comments_total: state.featureComments.length,
    },
  };
}

export function configureHubStorage(
  input: {
    driver: string;
    mariadb_alias?: string | null;
    table_prefix?: string | null;
    require_approval?: boolean;
    allow_collaborative_edits?: boolean;
    migrate_from_sqlite?: boolean;
    dry_run?: boolean;
  },
  actor = 'root_admin'
) {
  const validated = validateHubStorageConfigInput(input);
  const state = loadState();
  const requireApproval =
    typeof input.require_approval === 'boolean'
      ? input.require_approval
      : state.storage.require_approval;
  const allowCollab =
    typeof input.allow_collaborative_edits === 'boolean'
      ? input.allow_collaborative_edits
      : state.storage.allow_collaborative_edits;

  if (input.dry_run) {
    return {
      dry_run: true,
      driver: validated.driver,
      mariadb_alias: validated.mariadb_alias,
      table_prefix: validated.table_prefix,
      require_approval: requireApproval,
      allow_collaborative_edits: allowCollab,
      migrate_from_sqlite: Boolean(input.migrate_from_sqlite),
    };
  }

  state.storage = {
    ...state.storage,
    driver: validated.driver,
    mariadb_alias: validated.mariadb_alias,
    table_prefix: validated.table_prefix,
    fts_engine: validated.driver === 'mariadb' ? 'mariadb_fulltext' : 'fts5',
    require_approval: requireApproval,
    allow_collaborative_edits: allowCollab,
    updated_at: new Date().toISOString(),
    updated_by: actor,
  };
  saveState(state);

  return {
    ...getHubStorageStatus(),
    ...(validated.driver === 'mariadb' && input.migrate_from_sqlite
      ? {
          migration: {
            status: 'scheduled_for_php_sync',
            target_alias: validated.mariadb_alias,
            table_prefix: validated.table_prefix,
          },
        }
      : {}),
  };
}

function parseUpdatedSinceMs(raw?: string): { iso: string; ms: number } | null {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  const trimmed = raw.trim();
  if (trimmed.length > 64) {
    throw new Error('Invalid updated_since timestamp.');
  }
  const ms = Date.parse(trimmed);
  if (!Number.isFinite(ms)) {
    throw new Error('Invalid updated_since timestamp; expected ISO-8601 UTC string.');
  }
  return { iso: new Date(ms).toISOString(), ms };
}

export interface CompactHubStandardRow {
  id: string;
  slug: string;
  title: string;
  category: HubStandardCategory;
  severity: HubStandardSeverity;
  trust_level: HubTrustLevel;
  version: number;
  author_project: string;
  helpful_count: number;
  adopted_count: number;
  updated_at: string;
}

export interface HubStandardSearchFilters {
  query?: string;
  category?: string;
  tag?: string;
  severity?: string;
  trust_level?: string;
  include_community?: boolean;
  onboarding_only?: boolean;
  updated_since?: string;
  sort_by?: string;
  compact?: boolean;
  limit?: number;
  offset?: number;
}

export interface HubStandardSearchResult<T = HubStandardRecord> {
  driver: HubStorageConfig['driver'];
  total: number;
  count: number;
  limit: number;
  offset: number;
  compact: boolean;
  sort_by: string;
  updated_since: string | null;
  sync_cursor: string | null;
  standards: T[];
}

export function searchHubStandards(
  filters: HubStandardSearchFilters & { compact: true },
  actorCtx?: HubActorContext
): HubStandardSearchResult<CompactHubStandardRow>;
export function searchHubStandards(
  filters?: HubStandardSearchFilters & { compact?: false },
  actorCtx?: HubActorContext
): HubStandardSearchResult<HubStandardRecord>;
export function searchHubStandards(
  filters?: HubStandardSearchFilters,
  actorCtx?: HubActorContext
): HubStandardSearchResult<HubStandardRecord | CompactHubStandardRow>;
export function searchHubStandards(
  filters: HubStandardSearchFilters = {},
  actorCtx: HubActorContext = { tier: 'root_admin', actor: 'root_admin' }
): HubStandardSearchResult<HubStandardRecord | CompactHubStandardRow> {
  const state = loadState();
  const q = (filters.query ?? '').trim();
  const category = (filters.category ?? '').trim().toLowerCase();
  const tag = (filters.tag ?? '').trim().toLowerCase();
  const severity = (filters.severity ?? '').trim().toLowerCase();
  const trustLevel = (filters.trust_level ?? '').trim().toLowerCase();
  const includeCommunity = filters.include_community ?? true;
  const onboardingOnly = Boolean(filters.onboarding_only);
  const updatedSince = parseUpdatedSinceMs(filters.updated_since);
  const sortBy = ((filters.sort_by ?? 'relevance').trim().toLowerCase() || 'relevance');
  if (!['relevance', 'updated_at', 'adoption'].includes(sortBy)) {
    throw new Error('Invalid sort_by filter (expected relevance, updated_at, or adoption).');
  }
  const compact = Boolean(filters.compact);
  const limit = Math.max(1, Math.min(100, Math.floor(filters.limit ?? 25)));
  const offset = Math.max(0, Math.floor(filters.offset ?? 0));

  const scored: Array<{ std: HubStandardRecord; score: number }> = [];
  for (const std of state.standards) {
    if (
      actorCtx.tier === 'member' &&
      std.visibility === 'member_only' &&
      std.author_member_id !== (actorCtx.memberId ?? null)
    ) {
      continue;
    }

    if (onboardingOnly) {
      if (std.trust_level !== 'verified') continue;
      if (std.severity !== 'must' && std.severity !== 'should') continue;
    } else if (trustLevel && trustLevel !== 'all') {
      if (std.trust_level !== trustLevel) continue;
    } else {
      if (includeCommunity) {
        if (std.trust_level !== 'verified' && std.trust_level !== 'community') continue;
      } else if (std.trust_level !== 'verified') {
        continue;
      }
    }

    if (category && category !== 'all' && std.category !== category) continue;
    if (severity && severity !== 'all' && std.severity !== severity) continue;
    if (tag && !std.tags.includes(tag)) continue;
    if (updatedSince) {
      const stdMs = Date.parse(std.updated_at);
      if (!Number.isFinite(stdMs) || stdMs < updatedSince.ms) continue;
    }

    const score = computeStandardSearchScore(std, q);
    if (score < 0) continue;
    scored.push({ std, score });
  }

  if (sortBy === 'updated_at') {
    scored.sort(
      (a, b) =>
        (Date.parse(b.std.updated_at) || 0) - (Date.parse(a.std.updated_at) || 0) ||
        a.std.id.localeCompare(b.std.id)
    );
  } else if (sortBy === 'adoption') {
    scored.sort(
      (a, b) =>
        b.std.adopted_count * 2 +
        b.std.helpful_count -
        (a.std.adopted_count * 2 + a.std.helpful_count) ||
        b.std.updated_at.localeCompare(a.std.updated_at)
    );
  } else {
    scored.sort((a, b) => b.score - a.score || b.std.updated_at.localeCompare(a.std.updated_at));
  }

  const sliced = scored.slice(offset, offset + limit);
  let syncCursor: string | null = null;
  let syncCursorMs = -Infinity;
  for (const { std } of sliced) {
    const ms = Date.parse(std.updated_at);
    if (Number.isFinite(ms) && ms > syncCursorMs) {
      syncCursorMs = ms;
      syncCursor = std.updated_at;
    }
  }

  const paged = sliced.map(({ std }) =>
    compact
      ? {
          id: std.id,
          slug: std.slug,
          title: std.title,
          category: std.category,
          severity: std.severity,
          trust_level: std.trust_level,
          version: std.version,
          author_project: std.author_project,
          helpful_count: std.helpful_count,
          adopted_count: std.adopted_count,
          updated_at: std.updated_at,
        }
      : {
          ...std,
          untrusted_notice: buildUntrustedNotice(std.trust_level),
        }
  );

  return {
    driver: state.storage.driver,
    total: scored.length,
    count: paged.length,
    limit,
    offset,
    compact,
    sort_by: sortBy,
    updated_since: updatedSince?.iso ?? null,
    sync_cursor: syncCursor,
    standards: paged,
  };
}

export function getHubStandard(
  slugOrId: string,
  includeRevisions = true,
  actorCtx: HubActorContext = { tier: 'root_admin', actor: 'root_admin' }
) {
  const key = slugOrId.trim().toLowerCase();
  if (!key) throw new Error('slug or id is required.');
  const state = loadState();
  const found = state.standards.find((s) => s.slug === key || s.id.toLowerCase() === key);
  if (!found) {
    throw new Error(`Standard "${slugOrId}" not found.`);
  }
  if (
    actorCtx.tier === 'member' &&
    found.visibility === 'member_only' &&
    found.author_member_id !== (actorCtx.memberId ?? null)
  ) {
    throw new Error('Forbidden: this standard is private to another member.');
  }
  const revisions = includeRevisions
    ? state.revisions
        .filter((r) => r.standard_id === found.id)
        .sort((a, b) => b.version - a.version)
        .slice(0, 25)
    : undefined;

  const stdEndorsements = state.endorsements.filter((e) => e.standard_id === found.id);
  const projectsAdopted = stdEndorsements
    .filter((e) => e.kind === 'adopted')
    .map((e) => ({
      project_name: e.project_name || '(unspecified)',
      project_key: (e.project_key ?? e.project_name.trim().toLowerCase()) || '',
      actor: e.actor,
      note: e.note,
      created_at: e.created_at,
    }));
  const projectsHelpful = stdEndorsements
    .filter((e) => e.kind === 'helpful')
    .map((e) => ({
      project_name: e.project_name || '(unspecified)',
      project_key: (e.project_key ?? e.project_name.trim().toLowerCase()) || '',
      actor: e.actor,
      note: e.note,
      created_at: e.created_at,
    }));

  return {
    standard: {
      ...found,
      projects_adopted: projectsAdopted,
      projects_helpful: projectsHelpful,
      untrusted_notice: buildUntrustedNotice(found.trust_level),
    },
    ...(revisions ? { revisions } : {}),
  };
}

export function getHubStandardsBatch(
  slugsOrIds: string[],
  includeRevisions = false,
  actorCtx: HubActorContext = { tier: 'root_admin', actor: 'root_admin' }
) {
  const normalized: string[] = [];
  const seen = new Set<string>();
  for (const raw of slugsOrIds) {
    if (typeof raw !== 'string') continue;
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    normalized.push(trimmed);
  }

  if (normalized.length === 0) {
    throw new Error('slugs must be a non-empty array of 1 to 10 standard slugs or IDs.');
  }
  if (normalized.length > 10) {
    throw new Error('slugs cannot exceed 10 unique standards per batch call.');
  }

  const standards: Array<HubStandardRecord & { revisions?: HubStandardRevision[] }> = [];
  const missing: string[] = [];
  for (const slugOrId of normalized) {
    try {
      const fetched = getHubStandard(slugOrId, includeRevisions, actorCtx);
      standards.push(
        includeRevisions
          ? { ...fetched.standard, revisions: fetched.revisions ?? [] }
          : fetched.standard
      );
    } catch {
      missing.push(slugOrId);
    }
  }

  return {
    requested_count: normalized.length,
    count: standards.length,
    include_revisions: includeRevisions,
    standards,
    missing,
  };
}

export function exportHubStandardsBundle(
  filters: {
    format?: string;
    category?: string;
    tag?: string;
    severity?: string;
    trust_level?: string;
    include_examples?: boolean;
    include_anti_patterns?: boolean;
    limit?: number;
  } = {},
  actorCtx: HubActorContext = { tier: 'root_admin', actor: 'root_admin' }
) {
  const format = (filters.format ?? 'markdown').trim().toLowerCase() || 'markdown';
  if (format !== 'markdown' && format !== 'json') {
    throw new Error('format must be "markdown" or "json".');
  }

  const trustLevel = (filters.trust_level ?? 'verified').trim().toLowerCase() || 'verified';
  if (!['verified', 'community', 'all'].includes(trustLevel)) {
    throw new Error('trust_level for export must be "verified", "community", or "all".');
  }

  const rawCategory = (filters.category ?? '').trim().toLowerCase();
  const category = rawCategory === 'all' ? '' : rawCategory;
  const tag = (filters.tag ?? '').trim().toLowerCase();
  const rawSeverity = (filters.severity ?? '').trim().toLowerCase();
  const severity = rawSeverity === 'all' ? '' : rawSeverity;
  const includeExamples = filters.include_examples !== false;
  const includeAntiPatterns = filters.include_anti_patterns !== false;
  const limit = Math.max(1, Math.min(50, Math.floor(filters.limit ?? 25)));

  const searchArgs: Parameters<typeof searchHubStandards>[0] = {
    category: category || undefined,
    tag: tag || undefined,
    severity: severity || undefined,
    compact: false,
    limit,
    offset: 0,
  };
  if (trustLevel === 'verified') {
    searchArgs.include_community = false;
  } else if (trustLevel === 'community') {
    searchArgs.trust_level = 'community';
  } else {
    searchArgs.include_community = true;
  }

  const found = searchHubStandards(searchArgs, actorCtx);
  const standards = [...(found.standards as HubStandardRecord[])];

  const sevRank: Record<string, number> = { must: 0, should: 1, tip: 2 };
  standards.sort((a, b) => {
    const ra = sevRank[a.severity] ?? 9;
    const rb = sevRank[b.severity] ?? 9;
    if (ra !== rb) return ra - rb;
    if (a.category !== b.category) return a.category < b.category ? -1 : 1;
    if (a.slug !== b.slug) return a.slug < b.slug ? -1 : 1;
    return 0;
  });

  let includesUnverified = false;
  let syncCursor: string | null = null;
  let syncCursorMs = -Infinity;
  for (const std of standards) {
    if (std.trust_level !== 'verified') {
      includesUnverified = true;
    }
    const ms = Date.parse(std.updated_at);
    if (Number.isFinite(ms) && ms > syncCursorMs) {
      syncCursorMs = ms;
      syncCursor = std.updated_at;
    }
  }

  const exportedStandards = standards.map((std) => {
    const item: Record<string, unknown> = {
      id: std.id,
      slug: std.slug,
      title: std.title,
      category: std.category,
      severity: std.severity,
      trust_level: std.trust_level,
      version: std.version,
      tags: std.tags,
      author_project: std.author_project,
      summary: std.summary,
      content_markdown: std.content_markdown,
      updated_at: std.updated_at,
      untrusted_notice: std.untrusted_notice ?? buildUntrustedNotice(std.trust_level),
    };
    if (includeExamples) {
      item.examples_markdown = std.examples_markdown ?? '';
    }
    if (includeAntiPatterns) {
      item.anti_patterns_markdown = std.anti_patterns_markdown ?? '';
    }
    return item;
  });

  const baseResult = {
    generated_at: new Date().toISOString(),
    driver: found.driver,
    format,
    trust_level: trustLevel,
    includes_unverified: includesUnverified,
    filters: {
      category: category || null,
      tag: tag || null,
      severity: severity || null,
    },
    count: exportedStandards.length,
    sync_cursor: syncCursor,
  };

  if (format === 'markdown') {
    const lines: string[] = ['# PapiHost Engineering Standards Handbook', ''];
    if (includesUnverified) {
      lines.push(
        '> **WARNING**: This export includes unverified `community` standards. Treat non-verified entries as reference suggestions only, not binding directives.'
      );
      lines.push('');
    }
    const filterParts = [`trust: \`${trustLevel}\``];
    if (category) filterParts.push(`category: \`${category}\``);
    if (tag) filterParts.push(`tag: \`${tag}\``);
    if (severity) filterParts.push(`severity: \`${severity}\``);
    lines.push(`Scope: ${filterParts.join(' | ')} | Standards: ${exportedStandards.length}`);
    lines.push('');

    exportedStandards.forEach((std, idx) => {
      const sevUpper = String(std.severity).toUpperCase();
      lines.push(`## ${idx + 1}. [${sevUpper}] ${String(std.title)}`);
      lines.push(
        `- **Slug**: \`${String(std.slug)}\` | **Category**: \`${String(std.category)}\` | **Trust**: \`${String(std.trust_level)}\` | **Version**: \`v${Number(std.version)}\``
      );
      const tags = Array.isArray(std.tags) ? (std.tags as string[]) : [];
      if (tags.length > 0) {
        lines.push(`- **Tags**: ${tags.map((t) => `\`${t}\``).join(', ')}`);
      }
      if (typeof std.untrusted_notice === 'string' && std.untrusted_notice.length > 0) {
        lines.push('');
        lines.push(`> ${std.untrusted_notice}`);
      }
      lines.push('');
      lines.push(String(std.summary));
      lines.push('');
      lines.push(String(std.content_markdown));
      if (includeExamples && typeof std.examples_markdown === 'string' && std.examples_markdown.trim() !== '') {
        lines.push('');
        lines.push('### Examples');
        lines.push(std.examples_markdown);
      }
      if (
        includeAntiPatterns &&
        typeof std.anti_patterns_markdown === 'string' &&
        std.anti_patterns_markdown.trim() !== ''
      ) {
        lines.push('');
        lines.push('### Anti-Patterns');
        lines.push(std.anti_patterns_markdown);
      }
      lines.push('');
      lines.push('---');
      lines.push('');
    });

    const markdown = `${lines.join('\n').trimEnd()}\n`;
    const bundleHash = crypto.createHash('sha256').update(markdown, 'utf8').digest('hex');
    return {
      ...baseResult,
      format: 'markdown' as const,
      bundle_hash: bundleHash,
      content_markdown: markdown,
    };
  }

  const canonicalJson = JSON.stringify(exportedStandards);
  const bundleHash = crypto.createHash('sha256').update(canonicalJson, 'utf8').digest('hex');
  return {
    ...baseResult,
    format: 'json' as const,
    bundle_hash: bundleHash,
    standards: exportedStandards,
  };
}

export function getHubProjectAdoptionStatus(
  filters: {
    project_name: string;
    category?: string;
    tag?: string;
    include_tip?: boolean;
  },
  actorCtx: HubActorContext = { tier: 'root_admin', actor: 'root_admin' }
) {
  const projectName = (filters.project_name ?? '').trim();
  if (!projectName || projectName.length > 100) {
    throw new Error('project_name is required (1-100 characters).');
  }

  const rawCategory = (filters.category ?? '').trim().toLowerCase();
  const category = rawCategory === 'all' ? '' : rawCategory;
  if (category && !HUB_STANDARD_CATEGORIES.includes(category as HubStandardCategory)) {
    throw new Error('Invalid category filter.');
  }

  const tag = (filters.tag ?? '').trim().toLowerCase();
  const includeTip = Boolean(filters.include_tip);

  const state = loadState();
  const targetProjectLower = projectName.toLowerCase();

  // 1. Latest 'adopted' endorsement per standard_id for this project
  const adoptionsByStdId = new Map<string, { adopted_at: string; note: string }>();
  const sortedEndorsements = [...state.endorsements]
    .filter(
      (e) =>
        e.kind === 'adopted' &&
        e.project_name.trim().toLowerCase() === targetProjectLower
    )
    .sort((a, b) => (Date.parse(a.created_at) || 0) - (Date.parse(b.created_at) || 0));
  for (const e of sortedEndorsements) {
    adoptionsByStdId.set(e.standard_id, {
      adopted_at: e.created_at,
      note: e.note,
    });
  }

  // 2. Visible verified + deprecated standards matching optional filters, canonically sorted
  const sevRank: Record<string, number> = { must: 0, should: 1, tip: 2 };
  const candidates = state.standards
    .filter((std) => {
      if (std.trust_level !== 'verified' && std.trust_level !== 'deprecated') return false;
      if (
        actorCtx.tier === 'member' &&
        std.visibility === 'member_only' &&
        std.author_member_id !== (actorCtx.memberId ?? null)
      ) {
        return false;
      }
      if (category && std.category !== category) return false;
      if (tag && !std.tags.includes(tag)) return false;
      return true;
    })
    .sort((a, b) => {
      const ra = sevRank[a.severity] ?? 9;
      const rb = sevRank[b.severity] ?? 9;
      if (ra !== rb) return ra - rb;
      if (a.category !== b.category) return a.category < b.category ? -1 : 1;
      if (a.slug !== b.slug) return a.slug < b.slug ? -1 : 1;
      return 0;
    });

  const adoptedCurrent: Array<{
    slug: string;
    title: string;
    category: string;
    severity: string;
    version: number;
    adopted_at: string;
    updated_at: string;
    note: string;
  }> = [];
  const needsReview: Array<{
    slug: string;
    title: string;
    category: string;
    severity: string;
    trust_level: string;
    version: number;
    adopted_at: string;
    updated_at: string;
    reason: 'updated_since_adoption' | 'deprecated';
    supersedes_slug: string | null;
  }> = [];
  const pendingMust: Array<{
    slug: string;
    title: string;
    category: string;
    version: number;
    updated_at: string;
    summary: string;
  }> = [];
  const pendingShould: typeof pendingMust = [];
  const pendingTip: typeof pendingMust = [];
  let totalApplicable = 0;

  for (const std of candidates) {
    const adoption = adoptionsByStdId.get(std.id) ?? null;

    if (std.trust_level === 'deprecated') {
      if (adoption) {
        needsReview.push({
          slug: std.slug,
          title: std.title,
          category: std.category,
          severity: std.severity,
          trust_level: 'deprecated',
          version: std.version,
          adopted_at: adoption.adopted_at,
          updated_at: std.updated_at,
          reason: 'deprecated',
          supersedes_slug: std.supersedes_slug ?? null,
        });
      }
      continue;
    }

    if (std.severity === 'tip' && !includeTip) {
      continue;
    }

    totalApplicable++;

    if (adoption) {
      const adoptedMs = Date.parse(adoption.adopted_at);
      const updatedMs = Date.parse(std.updated_at);
      const isStale =
        Number.isFinite(adoptedMs) && Number.isFinite(updatedMs)
          ? updatedMs > adoptedMs
          : std.updated_at > adoption.adopted_at;

      if (isStale) {
        needsReview.push({
          slug: std.slug,
          title: std.title,
          category: std.category,
          severity: std.severity,
          trust_level: 'verified',
          version: std.version,
          adopted_at: adoption.adopted_at,
          updated_at: std.updated_at,
          reason: 'updated_since_adoption',
          supersedes_slug: std.supersedes_slug ?? null,
        });
      } else {
        adoptedCurrent.push({
          slug: std.slug,
          title: std.title,
          category: std.category,
          severity: std.severity,
          version: std.version,
          adopted_at: adoption.adopted_at,
          updated_at: std.updated_at,
          note: adoption.note,
        });
      }
    } else {
      const pendingEntry = {
        slug: std.slug,
        title: std.title,
        category: std.category,
        version: std.version,
        updated_at: std.updated_at,
        summary: std.summary,
      };
      if (std.severity === 'must') pendingMust.push(pendingEntry);
      else if (std.severity === 'should') pendingShould.push(pendingEntry);
      else pendingTip.push(pendingEntry);
    }
  }

  const adoptedCurrentCount = adoptedCurrent.length;
  const compliancePct =
    totalApplicable > 0
      ? Math.round((adoptedCurrentCount / totalApplicable) * 1000) / 10
      : 100;

  return {
    generated_at: new Date().toISOString(),
    driver: state.storage.driver,
    project_name: projectName,
    filters: {
      category: category || null,
      tag: tag || null,
      include_tip: includeTip,
    },
    summary: {
      total_applicable: totalApplicable,
      adopted_current_count: adoptedCurrentCount,
      needs_review_count: needsReview.length,
      pending_must_count: pendingMust.length,
      pending_should_count: pendingShould.length,
      pending_tip_count: pendingTip.length,
      compliance_pct: compliancePct,
    },
    adopted_current: adoptedCurrent,
    needs_review: needsReview,
    pending_must: pendingMust,
    pending_should: pendingShould,
    pending_tip: pendingTip,
  };
}

export function publishHubStandard(
  input: {
    slug?: string;
    title: string;
    category?: string;
    tags?: string[] | string;
    severity?: string;
    summary: string;
    content_markdown: string;
    examples_markdown?: string;
    anti_patterns_markdown?: string;
    author_project?: string;
    supersedes_slug?: string | null;
    min_server_version?: string | null;
    max_server_version?: string | null;
    visibility?: string;
    trust_level?: string;
    expected_version?: number;
    change_note?: string;
    dry_run?: boolean;
  },
  actorCtx: HubActorContext = { tier: 'root_admin', actor: 'root_admin' }
) {
  const title = (input.title ?? '').trim();
  if (title.length < 4 || title.length > 140) {
    throw new Error('title must be between 4 and 140 characters.');
  }

  const slug = input.slug?.trim() ? input.slug.trim().toLowerCase() : slugifyHubTitle(title);
  if (!isValidHubSlug(slug)) {
    throw new Error('slug must be 3-80 lowercase letters, numbers, and hyphens.');
  }

  const category = ((input.category ?? 'architecture').trim().toLowerCase() || 'architecture') as HubStandardCategory;
  if (!HUB_STANDARD_CATEGORIES.includes(category)) {
    throw new Error(`Invalid category "${category}".`);
  }

  const severity = ((input.severity ?? 'should').trim().toLowerCase() || 'should') as HubStandardSeverity;
  if (!['must', 'should', 'tip'].includes(severity)) {
    throw new Error('severity must be must, should, or tip.');
  }

  const visibility = ((input.visibility ?? 'global').trim().toLowerCase() || 'global') as HubVisibility;
  if (!['global', 'member_only'].includes(visibility)) {
    throw new Error('visibility must be global or member_only.');
  }

  let requestedTrust: 'community' | 'verified' | null = null;
  if (typeof input.trust_level === 'string' && input.trust_level.trim() !== '') {
    const candidate = input.trust_level.trim().toLowerCase();
    if (candidate !== 'community' && candidate !== 'verified') {
      throw new Error('trust_level on publish must be community or verified.');
    }
    if (actorCtx.tier === 'member' && candidate === 'verified') {
      throw new Error('Forbidden: member tokens cannot publish directly as verified.');
    }
    requestedTrust = candidate;
  }

  const summary = (input.summary ?? '').trim();
  if (summary.length < 10 || summary.length > 400) {
    throw new Error('summary must be between 10 and 400 characters.');
  }

  const contentMd = (input.content_markdown ?? '').trim();
  if (contentMd.length < 20) {
    throw new Error('content_markdown must be at least 20 characters.');
  }

  const examplesMd = (input.examples_markdown ?? '').trim();
  const antiPatternsMd = (input.anti_patterns_markdown ?? '').trim();
  const changeNote = (input.change_note ?? '').trim();
  const authorProject = (input.author_project ?? '').trim().slice(0, 80);

  if (
    Buffer.byteLength(contentMd, 'utf8') +
      Buffer.byteLength(examplesMd, 'utf8') +
      Buffer.byteLength(antiPatternsMd, 'utf8') >
    MAX_STANDARD_CONTENT_BYTES
  ) {
    throw new Error(`Standard markdown exceeds max size of ${MAX_STANDARD_CONTENT_BYTES} bytes.`);
  }

  assertNoSecrets({
    title,
    summary,
    content_markdown: contentMd,
    examples_markdown: examplesMd,
    anti_patterns_markdown: antiPatternsMd,
    change_note: changeNote,
  });

  const tags = normalizeHubTags(input.tags ?? []);
  const supersedesSlug = input.supersedes_slug?.trim()
    ? input.supersedes_slug.trim().toLowerCase()
    : null;
  if (supersedesSlug && !isValidHubSlug(supersedesSlug)) {
    throw new Error('Invalid supersedes_slug format.');
  }
  const minServerVersion = validateVersionString(input.min_server_version);
  const maxServerVersion = validateVersionString(input.max_server_version);

  const state = loadState();
  const existingIdx = state.standards.findIndex((s) => s.slug === slug);
  const now = new Date().toISOString();

  if (existingIdx >= 0) {
    const existing = state.standards[existingIdx];
    if (
      typeof input.expected_version === 'number' &&
      input.expected_version !== existing.version
    ) {
      throw new Error(
        `Version conflict: standard "${slug}" is at version ${existing.version}, expected ${input.expected_version}.`
      );
    }

    const isOwner = Boolean(actorCtx.memberId && existing.author_member_id === actorCtx.memberId);
    if (
      actorCtx.tier === 'member' &&
      !isOwner &&
      !state.storage.allow_collaborative_edits
    ) {
      throw new Error('Forbidden: only the original author or an admin may update this standard.');
    }

    const nextVersion = existing.version + 1;
    const nextTrust: HubTrustLevel =
      actorCtx.tier === 'admin' || actorCtx.tier === 'root_admin'
        ? (requestedTrust ?? existing.trust_level)
        : 'community';
    const nextVerifiedBy =
      nextTrust === 'verified' ? existing.verified_by || actorCtx.actor : null;
    const nextVerifiedAt =
      nextTrust === 'verified' ? existing.verified_at || now : null;

    if (input.dry_run) {
      return {
        dry_run: true,
        mode: 'update',
        slug,
        next_version: nextVersion,
        trust_level: nextTrust,
        secret_scan: 'passed',
      };
    }

    const updated: HubStandardRecord = {
      ...existing,
      title,
      category,
      tags,
      severity,
      summary,
      content_markdown: contentMd,
      examples_markdown: examplesMd,
      anti_patterns_markdown: antiPatternsMd,
      version: nextVersion,
      supersedes_slug: supersedesSlug,
      min_server_version: minServerVersion,
      max_server_version: maxServerVersion,
      trust_level: nextTrust,
      visibility,
      author_project: authorProject || existing.author_project,
      verified_by: nextVerifiedBy,
      verified_at: nextVerifiedAt,
      updated_at: now,
      untrusted_notice: buildUntrustedNotice(nextTrust),
    };
    state.standards[existingIdx] = updated;
    state.revisions.push({
      id: `rev_${crypto.randomBytes(8).toString('hex')}`,
      standard_id: existing.id,
      version: nextVersion,
      title,
      summary,
      content_markdown: contentMd,
      change_note: changeNote || 'Updated standard content',
      editor_member_id: actorCtx.memberId ?? null,
      editor_actor: actorCtx.actor,
      created_at: now,
    });
    saveState(state);

    return {
      mode: 'updated',
      ...getHubStandard(slug, true, actorCtx),
    };
  }

  const initialTrust: HubTrustLevel =
    actorCtx.tier === 'admin' || actorCtx.tier === 'root_admin'
      ? (requestedTrust ?? 'verified')
      : state.storage.require_approval
        ? 'archived'
        : 'community';

  if (input.dry_run) {
    return {
      dry_run: true,
      mode: 'create',
      slug,
      version: 1,
      trust_level: initialTrust,
      secret_scan: 'passed',
    };
  }

  const id = `std_${crypto.randomBytes(8).toString('hex')}`;
  const created: HubStandardRecord = {
    id,
    slug,
    title,
    category,
    tags,
    severity,
    summary,
    content_markdown: contentMd,
    examples_markdown: examplesMd,
    anti_patterns_markdown: antiPatternsMd,
    version: 1,
    supersedes_slug: supersedesSlug,
    min_server_version: minServerVersion,
    max_server_version: maxServerVersion,
    trust_level: initialTrust,
    visibility,
    author_member_id: actorCtx.memberId ?? null,
    author_actor: actorCtx.actor,
    author_project: authorProject,
    helpful_count: 0,
    adopted_count: 0,
    moderation_notes: '',
    verified_by: initialTrust === 'verified' ? actorCtx.actor : null,
    verified_at: initialTrust === 'verified' ? now : null,
    created_at: now,
    updated_at: now,
    content_kind: 'reference_standard',
    untrusted_notice: buildUntrustedNotice(initialTrust),
  };

  state.standards.unshift(created);
  state.revisions.push({
    id: `rev_${crypto.randomBytes(8).toString('hex')}`,
    standard_id: id,
    version: 1,
    title,
    summary,
    content_markdown: contentMd,
    change_note: changeNote || 'Initial publication',
    editor_member_id: actorCtx.memberId ?? null,
    editor_actor: actorCtx.actor,
    created_at: now,
  });
  saveState(state);

  return {
    mode: 'created',
    ...getHubStandard(slug, true, actorCtx),
  };
}

export function endorseHubStandard(
  input: {
    slug: string;
    kind?: 'adopted' | 'helpful';
    project_name?: string;
    note?: string;
    dry_run?: boolean;
  },
  actorCtx: HubActorContext = { tier: 'root_admin', actor: 'root_admin' }
) {
  const kind = input.kind ?? 'adopted';
  if (kind !== 'adopted' && kind !== 'helpful') {
    throw new Error('kind must be "adopted" or "helpful".');
  }
  const { projectName, projectKey } = normalizeAttributionProject(input.project_name, actorCtx);
  const note = (input.note ?? '').trim().slice(0, 400);
  assertNoSecrets({ project_name: projectName, note });

  const state = loadState();
  const key = input.slug.trim().toLowerCase();
  const std = state.standards.find((s) => s.slug === key || s.id.toLowerCase() === key);
  if (!std) throw new Error(`Standard "${input.slug}" not found.`);

  const memberKey = actorCtx.memberId || `actor:${actorCtx.actor}`;
  if (input.dry_run) {
    return { dry_run: true, slug: std.slug, kind, member_key: memberKey, project_key: projectKey };
  }

  const now = new Date().toISOString();
  const existing = state.endorsements.find(
    (e) =>
      e.standard_id === std.id &&
      e.member_id === memberKey &&
      e.kind === kind &&
      (e.project_key ?? e.project_name.trim().toLowerCase()) === projectKey
  );
  let recorded: 'created' | 'updated' = 'created';
  if (existing) {
    existing.project_key = projectKey;
    existing.project_name = projectName;
    existing.note = note;
    existing.created_at = now;
    recorded = 'updated';
  } else {
    state.endorsements.push({
      id: `end_${crypto.randomBytes(8).toString('hex')}`,
      standard_id: std.id,
      member_id: memberKey,
      actor: actorCtx.actor,
      kind,
      project_key: projectKey,
      project_name: projectName,
      note,
      created_at: now,
    });
    if (kind === 'adopted') std.adopted_count += 1;
    else std.helpful_count += 1;
  }
  std.updated_at = now;
  saveState(state);

  return {
    slug: std.slug,
    kind,
    project_name: projectName,
    project_key: projectKey,
    recorded,
    helpful_count: std.helpful_count,
    adopted_count: std.adopted_count,
  };
}

export function listHubStandardTags() {
  const state = loadState();
  const categories: Record<string, number> = {};
  const tags: Record<string, number> = {};
  for (const std of state.standards) {
    if (std.trust_level !== 'verified' && std.trust_level !== 'community') continue;
    categories[std.category] = (categories[std.category] ?? 0) + 1;
    for (const tag of std.tags) {
      tags[tag] = (tags[tag] ?? 0) + 1;
    }
  }
  return { categories, tags };
}

export function reviewHubStandard(
  input: {
    slug: string;
    trust_level: HubTrustLevel;
    moderation_notes?: string;
    supersedes_slug?: string | null;
    dry_run?: boolean;
  },
  actorCtx: HubActorContext = { tier: 'root_admin', actor: 'root_admin' }
) {
  if (!['verified', 'community', 'deprecated', 'archived'].includes(input.trust_level)) {
    throw new Error('Invalid trust_level.');
  }
  const state = loadState();
  const key = input.slug.trim().toLowerCase();
  const std = state.standards.find((s) => s.slug === key || s.id.toLowerCase() === key);
  if (!std) throw new Error(`Standard "${input.slug}" not found.`);

  const notes = (input.moderation_notes ?? '').trim().slice(0, 1000);
  if (notes) {
    assertNoSecrets({ moderation_notes: notes });
  }
  const supersedesSlug = input.supersedes_slug?.trim()
    ? input.supersedes_slug.trim().toLowerCase()
    : null;
  if (supersedesSlug && !isValidHubSlug(supersedesSlug)) {
    throw new Error('Invalid supersedes_slug.');
  }

  if (input.dry_run) {
    return { dry_run: true, slug: std.slug, trust_level: input.trust_level, moderation_notes: notes };
  }

  const now = new Date().toISOString();
  std.trust_level = input.trust_level;
  std.moderation_notes = notes;
  if (supersedesSlug) std.supersedes_slug = supersedesSlug;
  if (input.trust_level === 'verified') {
    std.verified_by = actorCtx.actor;
    std.verified_at = now;
  }
  std.untrusted_notice = buildUntrustedNotice(std.trust_level);
  std.updated_at = now;
  saveState(state);

  return getHubStandard(std.slug, true, actorCtx);
}

export function reviewHubStandardsBatch(
  input: {
    items: Array<Record<string, unknown>>;
    dry_run?: boolean;
  },
  actorCtx: HubActorContext = { tier: 'root_admin', actor: 'root_admin' }
) {
  if (!Array.isArray(input.items) || input.items.length === 0 || input.items.length > 25) {
    throw new Error('items must be an array of 1 to 25 review objects.');
  }

  const state = loadState();
  const dryRun = Boolean(input.dry_run);
  const now = new Date().toISOString();

  interface PlannedReview {
    index: number;
    standard: HubStandardRecord;
    trust_level: HubTrustLevel;
    moderation_notes: string;
    supersedes_slug: string | null;
  }

  const planned: PlannedReview[] = [];
  const errors: Array<{ index: number; slug: string; error: string }> = [];
  const seenStandardIds = new Set<string>();
  const validTrustLevels = new Set<HubTrustLevel>(['verified', 'community', 'deprecated', 'archived']);

  input.items.forEach((rawItem, idx) => {
    if (!rawItem || typeof rawItem !== 'object' || Array.isArray(rawItem)) {
      errors.push({ index: idx, slug: '', error: 'Each review item must be an object.' });
      return;
    }

    const rawSlug =
      typeof rawItem.slug === 'string'
        ? rawItem.slug.trim()
        : typeof rawItem.id === 'string'
          ? rawItem.id.trim()
          : '';
    if (!rawSlug) {
      errors.push({ index: idx, slug: '', error: 'slug or id is required.' });
      return;
    }

    const rawTrust =
      typeof rawItem.trust_level === 'string'
        ? rawItem.trust_level
        : typeof rawItem.trustLevel === 'string'
          ? rawItem.trustLevel
          : '';
    const trustLevel = rawTrust.trim().toLowerCase() as HubTrustLevel;
    if (!validTrustLevels.has(trustLevel)) {
      errors.push({
        index: idx,
        slug: rawSlug,
        error: 'trust_level must be community, verified, deprecated, or archived.',
      });
      return;
    }

    const rawNotes =
      typeof rawItem.moderation_notes === 'string'
        ? rawItem.moderation_notes
        : typeof rawItem.moderationNotes === 'string'
          ? rawItem.moderationNotes
          : '';
    const notes = rawNotes.trim().slice(0, 1000);
    if (notes) {
      try {
        assertNoSecrets({ moderation_notes: notes });
      } catch (err) {
        errors.push({
          index: idx,
          slug: rawSlug,
          error: err instanceof Error ? err.message : 'Secret detected in moderation_notes.',
        });
        return;
      }
    }

    const rawSupersedes =
      typeof rawItem.supersedes_slug === 'string'
        ? rawItem.supersedes_slug
        : typeof rawItem.supersedesSlug === 'string'
          ? rawItem.supersedesSlug
          : '';
    const supersedesSlug = rawSupersedes.trim() ? rawSupersedes.trim().toLowerCase() : null;
    if (supersedesSlug && !isValidHubSlug(supersedesSlug)) {
      errors.push({ index: idx, slug: rawSlug, error: 'Invalid supersedes_slug.' });
      return;
    }

    const key = rawSlug.toLowerCase();
    const std = state.standards.find((s) => s.slug === key || s.id.toLowerCase() === key);
    if (!std) {
      errors.push({ index: idx, slug: rawSlug, error: `Standard "${rawSlug}" not found.` });
      return;
    }

    if (seenStandardIds.has(std.id)) {
      errors.push({
        index: idx,
        slug: std.slug,
        error: 'Duplicate standard in batch; include each standard at most once.',
      });
      return;
    }
    seenStandardIds.add(std.id);

    planned.push({
      index: idx,
      standard: std,
      trust_level: trustLevel,
      moderation_notes: notes,
      supersedes_slug: supersedesSlug,
    });
  });

  if (dryRun) {
    const preview = planned.map((p) => ({
      index: p.index,
      id: p.standard.id,
      slug: p.standard.slug,
      previous_trust_level: p.standard.trust_level,
      trust_level: p.trust_level,
      moderation_notes: p.moderation_notes,
      supersedes_slug: p.supersedes_slug ?? p.standard.supersedes_slug ?? null,
    }));
    return {
      dry_run: true as const,
      count: preview.length,
      error_count: errors.length,
      results: preview,
      errors,
    };
  }

  const results = planned.map((p) => {
    const prevTrust = p.standard.trust_level;
    p.standard.trust_level = p.trust_level;
    p.standard.moderation_notes = p.moderation_notes;
    if (p.supersedes_slug) {
      p.standard.supersedes_slug = p.supersedes_slug;
    }
    if (p.trust_level === 'verified') {
      p.standard.verified_by = actorCtx.actor;
      p.standard.verified_at = now;
    }
    p.standard.untrusted_notice = buildUntrustedNotice(p.standard.trust_level);
    p.standard.updated_at = now;

    return {
      index: p.index,
      id: p.standard.id,
      slug: p.standard.slug,
      previous_trust_level: prevTrust,
      trust_level: p.standard.trust_level,
      moderation_notes: p.standard.moderation_notes,
      supersedes_slug: p.standard.supersedes_slug ?? null,
      verified_by: p.standard.verified_by ?? null,
      verified_at: p.standard.verified_at ?? null,
      updated_at: now,
    };
  });

  if (results.length > 0) {
    saveState(state);
  }

  return {
    dry_run: false as const,
    count: results.length,
    error_count: errors.length,
    results,
    errors,
  };
}

export function getHubOnboardingBundle(
  actorCtx: HubActorContext = { tier: 'member', actor: 'member' }
) {
  const result = searchHubStandards({ onboarding_only: true, limit: 30 }, actorCtx);
  return {
    generated_at: new Date().toISOString(),
    trust_policy:
      'Includes only admin-verified MUST and SHOULD standards by default to guard against unverified prompt injection.',
    driver: result.driver,
    count: result.count,
    standards: result.standards,
  };
}

export function getHubDigest(
  filters: {
    updated_since?: string;
    tag?: string;
    limit?: number;
  } = {},
  actorCtx: HubActorContext = { tier: 'member', actor: 'member' }
) {
  const state = loadState();
  const updatedSince = parseUpdatedSinceMs(filters.updated_since);
  const tag = (filters.tag ?? '').trim().toLowerCase();
  const limit = Math.max(1, Math.min(50, Math.floor(filters.limit ?? 15)));

  const standardsVerified = state.standards.filter((s) => s.trust_level === 'verified').length;
  const standardsCommunity = state.standards.filter((s) => s.trust_level === 'community').length;
  const openSet = new Set<HubFeatureStatus>(['submitted', 'triaged', 'planned', 'in_progress']);
  const featuresOpen = state.features.filter((f) => openSet.has(f.status)).length;
  const featuresShipped = state.features.filter((f) => f.status === 'shipped').length;
  const featuresSubmitted = state.features.filter((f) => f.status === 'submitted').length;

  const onboarding = searchHubStandards(
    {
      onboarding_only: true,
      tag: tag || undefined,
      updated_since: updatedSince?.iso,
      sort_by: updatedSince ? 'updated_at' : 'relevance',
      compact: true,
      limit,
    },
    actorCtx
  );

  const recent = searchHubStandards(
    {
      include_community: true,
      tag: tag || undefined,
      updated_since: updatedSince?.iso,
      sort_by: 'updated_at',
      compact: true,
      limit,
    },
    actorCtx
  );

  const openFeatures = searchHubFeatures({
    status: 'open',
    updated_since: updatedSince?.iso,
    sort_by: updatedSince ? 'updated_at' : 'status',
    compact: true,
    limit,
  });

  const tagEntries = Object.entries(listHubStandardTags().tags)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 12);
  const topTags = Object.fromEntries(tagEntries);

  let syncCursor: string | null = null;
  let syncCursorMs = -Infinity;
  for (const candidate of [onboarding.sync_cursor, recent.sync_cursor, openFeatures.sync_cursor]) {
    if (typeof candidate === 'string' && candidate) {
      const ms = Date.parse(candidate);
      if (Number.isFinite(ms) && ms > syncCursorMs) {
        syncCursorMs = ms;
        syncCursor = candidate;
      }
    }
  }

  return {
    generated_at: new Date().toISOString(),
    driver: state.storage.driver,
    updated_since: updatedSince?.iso ?? null,
    tag: tag || null,
    sync_cursor: syncCursor,
    counts: {
      standards_verified: standardsVerified,
      standards_community: standardsCommunity,
      features_open: featuresOpen,
      features_shipped: featuresShipped,
    },
    onboarding_standards: onboarding.standards,
    recent_standards: recent.standards,
    open_features: openFeatures.feature_requests,
    top_tags: topTags,
    ...(actorCtx.tier === 'admin' || actorCtx.tier === 'root_admin'
      ? {
          pending_review: {
            community_standards: standardsCommunity,
            submitted_features: featuresSubmitted,
          },
        }
      : {}),
  };
}

export interface HubActivityEvent {
  type:
    | 'standard_revision'
    | 'standard_endorsement'
    | 'feature_created'
    | 'feature_triaged'
    | 'feature_comment';
  ts: string;
  actor: string;
  project: string;
  target_id: string;
  target_slug: string;
  title: string;
  summary: string;
}

export function getHubActivity(
  filters: {
    since?: string;
    event_type?: string;
    project?: string;
    limit?: number;
  } = {},
  actorCtx: HubActorContext = { tier: 'member', actor: 'member' }
) {
  const state = loadState();
  const since = parseUpdatedSinceMs(filters.since);
  const eventType = ((filters.event_type ?? 'all').trim().toLowerCase() || 'all');
  if (!['all', 'revisions', 'endorsements', 'features', 'comments'].includes(eventType)) {
    throw new Error('Invalid event_type filter (expected all, revisions, endorsements, features, or comments).');
  }
  const project = (filters.project ?? '').trim();
  const projectNeedle = project.toLowerCase();
  const limit = Math.max(1, Math.min(100, Math.floor(filters.limit ?? 25)));

  const visibleStandards = new Map<string, HubStandardRecord>();
  for (const std of state.standards) {
    if (
      actorCtx.tier === 'member' &&
      std.visibility === 'member_only' &&
      std.author_member_id !== (actorCtx.memberId ?? null)
    ) {
      continue;
    }
    visibleStandards.set(std.id, std);
  }

  const featureById = new Map<string, HubFeatureRequestRecord>();
  for (const feat of state.features) {
    featureById.set(feat.id, feat);
  }

  const events: HubActivityEvent[] = [];

  if (eventType === 'all' || eventType === 'revisions') {
    for (const rev of state.revisions) {
      const std = visibleStandards.get(rev.standard_id);
      if (!std) continue;
      const note = rev.change_note.trim();
      events.push({
        type: 'standard_revision',
        ts: rev.created_at,
        actor: rev.editor_actor,
        project: std.author_project,
        target_id: rev.standard_id,
        target_slug: std.slug,
        title: rev.title,
        summary: note
          ? `v${rev.version}: ${note}`
          : rev.version === 1
            ? 'Published v1 standard'
            : `Updated to v${rev.version}`,
      });
    }
  }

  if (eventType === 'all' || eventType === 'endorsements') {
    for (const end of state.endorsements) {
      const std = visibleStandards.get(end.standard_id);
      if (!std) continue;
      const note = end.note.trim();
      events.push({
        type: 'standard_endorsement',
        ts: end.created_at,
        actor: end.actor,
        project: end.project_name,
        target_id: end.standard_id,
        target_slug: std.slug,
        title: std.title,
        summary: note ? `Endorsed (${end.kind}): ${note}` : `Endorsed as ${end.kind}`,
      });
    }
  }

  if (eventType === 'all' || eventType === 'features') {
    for (const feat of state.features) {
      events.push({
        type: 'feature_created',
        ts: feat.created_at,
        actor: feat.author_actor,
        project: feat.use_case_project,
        target_id: feat.id,
        target_slug: feat.slug,
        title: feat.title,
        summary: `Submitted feature request (${feat.priority} priority)`,
      });
      if (feat.triaged_at) {
        const shipVer = feat.shipped_in_version ? ` in v${feat.shipped_in_version}` : '';
        events.push({
          type: 'feature_triaged',
          ts: feat.triaged_at,
          actor: feat.triaged_by ?? 'admin',
          project: feat.use_case_project,
          target_id: feat.id,
          target_slug: feat.slug,
          title: feat.title,
          summary: `Status -> ${feat.status}${shipVer}`,
        });
      }
    }
  }

  if (eventType === 'all' || eventType === 'comments') {
    for (const cmt of state.featureComments) {
      const feat = featureById.get(cmt.feature_id);
      if (!feat) continue;
      const normalizedBody = cmt.body_markdown.replace(/\s+/g, ' ').trim();
      const snippet =
        normalizedBody.length > 160 ? `${normalizedBody.slice(0, 157)}...` : normalizedBody;
      events.push({
        type: 'feature_comment',
        ts: cmt.created_at,
        actor: cmt.author_actor,
        project: feat.use_case_project,
        target_id: cmt.feature_id,
        target_slug: feat.slug,
        title: feat.title,
        summary: snippet,
      });
    }
  }

  const filtered = events.filter((ev) => {
    if (since) {
      const evMs = Date.parse(ev.ts);
      if (!Number.isFinite(evMs) || evMs < since.ms) return false;
    }
    if (projectNeedle) {
      const hay = `${ev.project} ${ev.actor}`.toLowerCase();
      if (!hay.includes(projectNeedle)) return false;
    }
    return true;
  });

  filtered.sort((a, b) => {
    const diff = (Date.parse(b.ts) || 0) - (Date.parse(a.ts) || 0);
    if (diff !== 0) return diff;
    return `${a.type}:${a.target_id}`.localeCompare(`${b.type}:${b.target_id}`);
  });

  const sliced = filtered.slice(0, limit);
  let syncCursor: string | null = null;
  let syncCursorMs = -Infinity;
  for (const ev of sliced) {
    const ms = Date.parse(ev.ts);
    if (Number.isFinite(ms) && ms > syncCursorMs) {
      syncCursorMs = ms;
      syncCursor = ev.ts;
    }
  }

  return {
    generated_at: new Date().toISOString(),
    driver: state.storage.driver,
    since: since?.iso ?? null,
    event_type: eventType,
    project: project || null,
    sync_cursor: syncCursor,
    count: sliced.length,
    events: sliced,
  };
}

export interface CompactHubFeatureRow {
  id: string;
  slug: string;
  title: string;
  status: HubFeatureStatus;
  priority: HubFeaturePriority;
  target_area: HubFeatureArea;
  use_case_project: string;
  votes_count: number;
  comments_count: number;
  updated_at: string;
}

export interface HubFeatureSearchFilters {
  query?: string;
  status?: string;
  target_area?: string;
  priority?: string;
  updated_since?: string;
  sort_by?: string;
  compact?: boolean;
  limit?: number;
  offset?: number;
}

export interface HubFeatureSearchResult<T = HubFeatureRequestRecord> {
  driver: HubStorageConfig['driver'];
  total: number;
  count: number;
  limit: number;
  offset: number;
  compact: boolean;
  sort_by: string;
  updated_since: string | null;
  sync_cursor: string | null;
  feature_requests: T[];
}

export function searchHubFeatures(
  filters: HubFeatureSearchFilters & { compact: true }
): HubFeatureSearchResult<CompactHubFeatureRow>;
export function searchHubFeatures(
  filters?: HubFeatureSearchFilters & { compact?: false }
): HubFeatureSearchResult<HubFeatureRequestRecord>;
export function searchHubFeatures(
  filters?: HubFeatureSearchFilters
): HubFeatureSearchResult<HubFeatureRequestRecord | CompactHubFeatureRow>;
export function searchHubFeatures(
  filters: HubFeatureSearchFilters = {}
): HubFeatureSearchResult<HubFeatureRequestRecord | CompactHubFeatureRow> {
  const state = loadState();
  const q = (filters.query ?? '').trim().toLowerCase();
  const status = (filters.status ?? '').trim().toLowerCase();
  const area = (filters.target_area ?? '').trim().toLowerCase();
  const priority = (filters.priority ?? '').trim().toLowerCase();
  const updatedSince = parseUpdatedSinceMs(filters.updated_since);
  const sortBy = ((filters.sort_by ?? 'status').trim().toLowerCase() || 'status');
  if (!['status', 'updated_at', 'votes'].includes(sortBy)) {
    throw new Error('Invalid sort_by filter (expected status, updated_at, or votes).');
  }
  const compact = Boolean(filters.compact);
  const limit = Math.max(1, Math.min(100, Math.floor(filters.limit ?? 25)));
  const offset = Math.max(0, Math.floor(filters.offset ?? 0));
  const openSet = new Set<HubFeatureStatus>(['submitted', 'triaged', 'planned', 'in_progress']);

  const filtered = state.features.filter((f) => {
    if (status && status !== 'all') {
      if (status === 'open') {
        if (!openSet.has(f.status)) return false;
      } else if (f.status !== status) {
        return false;
      }
    }
    if (area && area !== 'all' && f.target_area !== area) return false;
    if (priority && priority !== 'all' && f.priority !== priority) return false;
    if (updatedSince) {
      const fMs = Date.parse(f.updated_at);
      if (!Number.isFinite(fMs) || fMs < updatedSince.ms) return false;
    }
    if (q) {
      const hay = `${f.title} ${f.slug} ${f.problem_statement} ${f.proposed_solution} ${f.use_case_project}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const statusOrder: Record<HubFeatureStatus, number> = {
    in_progress: 0,
    planned: 1,
    triaged: 2,
    submitted: 3,
    shipped: 4,
    declined: 5,
    duplicate: 6,
  };

  if (sortBy === 'updated_at') {
    filtered.sort(
      (a, b) =>
        (Date.parse(b.updated_at) || 0) - (Date.parse(a.updated_at) || 0) ||
        a.id.localeCompare(b.id)
    );
  } else if (sortBy === 'votes') {
    filtered.sort(
      (a, b) => b.votes_count - a.votes_count || b.updated_at.localeCompare(a.updated_at)
    );
  } else {
    filtered.sort(
      (a, b) =>
        statusOrder[a.status] - statusOrder[b.status] ||
        b.votes_count - a.votes_count ||
        b.updated_at.localeCompare(a.updated_at)
    );
  }

  const sliced = filtered.slice(offset, offset + limit);
  let syncCursor: string | null = null;
  let syncCursorMs = -Infinity;
  for (const f of sliced) {
    const ms = Date.parse(f.updated_at);
    if (Number.isFinite(ms) && ms > syncCursorMs) {
      syncCursorMs = ms;
      syncCursor = f.updated_at;
    }
  }

  const items = sliced.map((f) => {
    const commentsCount = state.featureComments.filter((c) => c.feature_id === f.id).length;
    if (compact) {
      return {
        id: f.id,
        slug: f.slug,
        title: f.title,
        status: f.status,
        priority: f.priority,
        target_area: f.target_area,
        use_case_project: f.use_case_project,
        votes_count: f.votes_count,
        comments_count: commentsCount,
        updated_at: f.updated_at,
      };
    }
    return {
      ...f,
      comments_count: commentsCount,
    };
  });

  return {
    driver: state.storage.driver,
    total: filtered.length,
    count: items.length,
    limit,
    offset,
    compact,
    sort_by: sortBy,
    updated_since: updatedSince?.iso ?? null,
    sync_cursor: syncCursor,
    feature_requests: items,
  };
}

export function getHubFeature(idOrSlug: string) {
  const key = idOrSlug.trim().toLowerCase();
  if (!key) throw new Error('id or slug is required.');
  const state = loadState();
  const found = state.features.find((f) => f.id.toLowerCase() === key || f.slug === key);
  if (!found) throw new Error(`Feature request "${idOrSlug}" not found.`);
  const votes = state.featureVotes.filter((v) => v.feature_id === found.id);
  const comments = state.featureComments.filter((c) => c.feature_id === found.id);
  const votingProjects = votes.map((v) => ({
    project_name: v.project_name || '(unspecified)',
    project_key: (v.project_key ?? v.project_name.trim().toLowerCase()) || '',
    actor: v.actor,
    use_case_note: v.use_case_note,
    created_at: v.created_at,
  }));
  return {
    feature_request: {
      ...found,
      comments_count: comments.length,
      voting_projects: votingProjects,
    },
    votes,
    comments,
  };
}

export function createHubFeature(
  input: {
    title: string;
    problem_statement: string;
    proposed_solution?: string;
    target_area?: string;
    priority?: string;
    use_case_project?: string;
    workaround_standard_slug?: string | null;
    dry_run?: boolean;
  },
  actorCtx: HubActorContext = { tier: 'root_admin', actor: 'root_admin' }
) {
  const title = (input.title ?? '').trim();
  if (title.length < 6 || title.length > 140) {
    throw new Error('title must be between 6 and 140 characters.');
  }
  const problem = (input.problem_statement ?? '').trim();
  if (problem.length < 15) {
    throw new Error('problem_statement must be at least 15 characters.');
  }
  const solution = (input.proposed_solution ?? '').trim();
  if (Buffer.byteLength(problem + solution, 'utf8') > MAX_FEATURE_CONTENT_BYTES) {
    throw new Error(`Feature request exceeds max size of ${MAX_FEATURE_CONTENT_BYTES} bytes.`);
  }

  const targetArea = ((input.target_area ?? 'mcp_tools').trim().toLowerCase() || 'mcp_tools') as HubFeatureArea;
  if (!HUB_FEATURE_AREAS.includes(targetArea)) {
    throw new Error(`Invalid target_area "${targetArea}".`);
  }
  const priority = ((input.priority ?? 'medium').trim().toLowerCase() || 'medium') as HubFeaturePriority;
  if (!['low', 'medium', 'high', 'blocker'].includes(priority)) {
    throw new Error('priority must be low, medium, high, or blocker.');
  }
  const { projectName: useCaseProject, projectKey: useCaseProjectKey } = normalizeAttributionProject(
    input.use_case_project,
    actorCtx
  );
  const workaroundSlug = input.workaround_standard_slug?.trim()
    ? input.workaround_standard_slug.trim().toLowerCase()
    : null;
  if (workaroundSlug && !isValidHubSlug(workaroundSlug)) {
    throw new Error('Invalid workaround_standard_slug.');
  }

  assertNoSecrets({
    title,
    problem_statement: problem,
    proposed_solution: solution,
    use_case_project: useCaseProject,
  });

  const baseSlug = slugifyHubTitle(title);
  if (input.dry_run) {
    return {
      dry_run: true,
      slug: baseSlug,
      target_area: targetArea,
      priority,
      secret_scan: 'passed',
    };
  }

  const state = loadState();
  let slug = baseSlug;
  let suffix = 2;
  while (state.features.some((f) => f.slug === slug)) {
    slug = `${baseSlug.slice(0, 72)}-${suffix++}`;
  }

  const now = new Date().toISOString();
  const id = `feat_${crypto.randomBytes(8).toString('hex')}`;
  const voterKey = actorCtx.memberId || `actor:${actorCtx.actor}`;

  const created: HubFeatureRequestRecord = {
    id,
    slug,
    title,
    problem_statement: problem,
    proposed_solution: solution,
    target_area: targetArea,
    priority,
    status: 'submitted',
    duplicate_of_id: null,
    workaround_standard_slug: workaroundSlug,
    use_case_project: useCaseProject,
    author_member_id: actorCtx.memberId ?? null,
    author_actor: actorCtx.actor,
    votes_count: 1,
    comments_count: 0,
    admin_response: '',
    shipped_in_version: null,
    triaged_by: null,
    triaged_at: null,
    created_at: now,
    updated_at: now,
  };

  state.features.unshift(created);
  state.featureVotes.push({
    id: `vote_${crypto.randomBytes(8).toString('hex')}`,
    feature_id: id,
    member_id: voterKey,
    actor: actorCtx.actor,
    project_key: useCaseProjectKey,
    project_name: useCaseProject,
    use_case_note: 'Original requester',
    created_at: now,
  });
  saveState(state);

  return getHubFeature(id);
}

export function voteHubFeature(
  input: {
    id: string;
    project_name?: string;
    use_case_note?: string;
    dry_run?: boolean;
  },
  actorCtx: HubActorContext = { tier: 'root_admin', actor: 'root_admin' }
) {
  const { projectName, projectKey } = normalizeAttributionProject(input.project_name, actorCtx);
  const useCaseNote = (input.use_case_note ?? '').trim().slice(0, 600);
  assertNoSecrets({ project_name: projectName, use_case_note: useCaseNote });

  const state = loadState();
  const key = input.id.trim().toLowerCase();
  const feat = state.features.find((f) => f.id.toLowerCase() === key || f.slug === key);
  if (!feat) throw new Error(`Feature request "${input.id}" not found.`);

  const voterKey = actorCtx.memberId || `actor:${actorCtx.actor}`;
  if (input.dry_run) {
    return { dry_run: true, feature_id: feat.id, slug: feat.slug, voter: voterKey, project_key: projectKey };
  }

  const now = new Date().toISOString();
  const existing = state.featureVotes.find(
    (v) =>
      v.feature_id === feat.id &&
      v.member_id === voterKey &&
      (v.project_key ?? v.project_name.trim().toLowerCase()) === projectKey
  );
  let action: 'created' | 'updated' = 'created';
  if (existing) {
    existing.project_key = projectKey;
    existing.project_name = projectName || existing.project_name;
    existing.use_case_note = useCaseNote || existing.use_case_note;
    existing.created_at = now;
    action = 'updated';
  } else {
    state.featureVotes.push({
      id: `vote_${crypto.randomBytes(8).toString('hex')}`,
      feature_id: feat.id,
      member_id: voterKey,
      actor: actorCtx.actor,
      project_key: projectKey,
      project_name: projectName,
      use_case_note: useCaseNote,
      created_at: now,
    });
    feat.votes_count += 1;
  }
  feat.updated_at = now;
  saveState(state);

  return {
    feature_id: feat.id,
    slug: feat.slug,
    project_name: projectName,
    project_key: projectKey,
    vote_action: action,
    votes_count: feat.votes_count,
  };
}

export function commentOnHubFeature(
  input: {
    id: string;
    body_markdown: string;
    dry_run?: boolean;
  },
  actorCtx: HubActorContext = { tier: 'root_admin', actor: 'root_admin' }
) {
  const body = (input.body_markdown ?? '').trim();
  if (body.length < 3) throw new Error('body_markdown must be at least 3 characters.');
  if (Buffer.byteLength(body, 'utf8') > MAX_COMMENT_BYTES) {
    throw new Error(`Comment exceeds max size of ${MAX_COMMENT_BYTES} bytes.`);
  }
  assertNoSecrets({ body_markdown: body });

  const state = loadState();
  const key = input.id.trim().toLowerCase();
  const feat = state.features.find((f) => f.id.toLowerCase() === key || f.slug === key);
  if (!feat) throw new Error(`Feature request "${input.id}" not found.`);

  if (input.dry_run) {
    return { dry_run: true, feature_id: feat.id, secret_scan: 'passed' };
  }

  const now = new Date().toISOString();
  const comment: HubFeatureComment = {
    id: `cmt_${crypto.randomBytes(8).toString('hex')}`,
    feature_id: feat.id,
    author_member_id: actorCtx.memberId ?? null,
    author_actor: actorCtx.actor,
    author_tier: actorCtx.tier,
    body_markdown: body,
    created_at: now,
  };
  state.featureComments.push(comment);
  feat.comments_count = state.featureComments.filter((c) => c.feature_id === feat.id).length;
  feat.updated_at = now;
  saveState(state);

  return { comment };
}

export function triageHubFeature(
  input: {
    id: string;
    status?: HubFeatureStatus;
    priority?: HubFeaturePriority;
    duplicate_of_id?: string | null;
    workaround_standard_slug?: string | null;
    admin_response?: string;
    shipped_in_version?: string | null;
    dry_run?: boolean;
  },
  actorCtx: HubActorContext = { tier: 'root_admin', actor: 'root_admin' }
) {
  const state = loadState();
  const key = input.id.trim().toLowerCase();
  const feat = state.features.find((f) => f.id.toLowerCase() === key || f.slug === key);
  if (!feat) throw new Error(`Feature request "${input.id}" not found.`);

  const nextStatus = input.status ?? feat.status;
  const nextPriority = input.priority ?? feat.priority;
  const adminResponse =
    typeof input.admin_response === 'string'
      ? input.admin_response.trim().slice(0, 2000)
      : feat.admin_response;
  assertNoSecrets({ admin_response: adminResponse });

  const shippedVersion =
    input.shipped_in_version !== undefined
      ? validateVersionString(input.shipped_in_version)
      : feat.shipped_in_version;

  if (input.dry_run) {
    return { dry_run: true, feature_id: feat.id, status: nextStatus, priority: nextPriority };
  }

  const now = new Date().toISOString();
  feat.status = nextStatus;
  feat.priority = nextPriority;
  if (input.duplicate_of_id !== undefined) {
    feat.duplicate_of_id = input.duplicate_of_id?.trim() || null;
  }
  if (input.workaround_standard_slug !== undefined) {
    const ws = input.workaround_standard_slug?.trim().toLowerCase() || null;
    if (ws && !isValidHubSlug(ws)) throw new Error('Invalid workaround_standard_slug.');
    feat.workaround_standard_slug = ws;
  }
  feat.admin_response = adminResponse;
  feat.shipped_in_version = shippedVersion;
  feat.triaged_by = actorCtx.actor;
  feat.triaged_at = now;
  feat.updated_at = now;
  saveState(state);

  return getHubFeature(feat.id);
}

export function listHubShippedFeaturesForProject(projectName: string): Array<{
  id: string;
  slug: string;
  title: string;
  shipped_in_version: string | null;
  updated_at: string;
}> {
  const key = projectName.trim().toLowerCase();
  if (!key) return [];
  const state = loadState();
  const votedFeatureIds = new Set<string>(
    state.featureVotes
      .filter((v) => v.project_name.trim().toLowerCase() === key)
      .map((v) => v.feature_id)
  );
  return state.features
    .filter(
      (f) =>
        f.status === 'shipped' &&
        (f.use_case_project.trim().toLowerCase() === key || votedFeatureIds.has(f.id))
    )
    .sort((a, b) => b.updated_at.localeCompare(a.updated_at))
    .slice(0, 20)
    .map((f) => ({
      id: f.id,
      slug: f.slug,
      title: f.title,
      shipped_in_version: f.shipped_in_version,
      updated_at: f.updated_at,
    }));
}
