# Default MCP Server (`applh.com/mcp`) — Improvement Roadmap, Use Cases & AI Agent Prompt

This document captures the full architectural advisory, observed integration friction, concrete use cases, and copy-paste AI engineering prompts for upgrading the **outbound default MCP server** (configured in F.R.A.I.S.E. via `DEFAULT_MCP_SERVER_CONFIG`, defaulting to `https://applh.com/mcp`).

> **Scope Distinction**: F.R.A.I.S.E. exposes its own *inbound* content MCP server at `/api/mcp` (documented in [`docs/MCP_SERVER_GUIDE.md`](./MCP_SERVER_GUIDE.md)). This document focuses on the *outbound* shared infrastructure MCP server (`https://applh.com/mcp`) that provides reusable SQLite, Virtual File Storage (VFS), Transactional Email, and serverless operational primitives to F.R.A.I.S.E. and other web applications / AI agents.

---

## 1. Empirical Integration Audit (Observed Friction in F.R.A.I.S.E.)

Inspecting how F.R.A.I.S.E. currently integrates with the default MCP server reveals several client-side adapters and defensive workarounds that can be simplified or eliminated by upgrading the server directly:

| F.R.A.I.S.E. Module | Current Workaround Required on Client | Root Cause on Default MCP Server |
| :--- | :--- | :--- |
| `lib/mcp/default-server.ts` (`extractToolResultError`) | Parses JSON `{ "error": "..." }` inside `content[0].text` even when `isError` is absent or `false`. | Remote tool failures do not consistently set `isError: true` or return a standardized error code envelope. |
| `lib/mcp/default-server.ts` (`classifyMcpTool`, `selectPreferredTool`) | Uses regex heuristics on tool names and descriptions to guess email/SQLite/VFS tools and parameter keys (`sql`/`query`/`statement`, `path`/`filePath`/`key`, etc.). | No standardized capability conventions, `outputSchema`, or MCP `annotations` (`readOnlyHint`, `destructiveHint`, `idempotentHint`). |
| `lib/integrations/sqlite-ledger.ts` (`ensureRemoteDatabaseAndLedger`, `interpolateParameterizedSqlFallback`) | Runs a 3-step fail → detect `"does not exist"` string → call `create_database` → retry loop; falls back to SQL literal quoting if `params` is not advertised in `inputSchema`. | No `autoCreate: true` option on SQLite query tools; parameterized `params` binding is not guaranteed across all SQLite tools. |
| `lib/integrations/backup-store.ts` (`saveBackupSnapshot`) | Sends **1 sequential JSON-RPC HTTP call per document** (`INSERT OR REPLACE`) after `DELETE FROM`, risking timeouts and partial non-atomic snapshots on 100–250+ document backups. | No atomic `sqlite_batch` / `sqlite_transaction` tool accepting multiple parameterized statements inside `BEGIN IMMEDIATE ... COMMIT`. |
| `lib/integrations/sqlite-reports.ts` (`validateReadOnlySqliteQuery`) | Relies on regex filtering (`FORBIDDEN_SQL_KEYWORDS`) to keep ad-hoc admin and Copilot SQL queries read-only. | No driver-enforced read-only query tool (`SQLITE_OPEN_READONLY` / `PRAGMA query_only = ON`) with statement timeout and row truncation metadata. |
| `lib/integrations/virtual-storage.ts` | Enforces namespace confinement (`briefs/`, `prompts/`, `reports/`, `templates/`, `backups/`) and 200 KiB UTF-8 text-only caps purely client-side; guesses file list shapes across 5 JSON keys and newline text. | No token-scoped server-side prefix jail, no unified VFS metadata schema (`sha256`, `sizeBytes`, `mimeType`), no optimistic concurrency (`ifMatch`), and no binary / presigned download flow. |
| `lib/integrations/email-templates.ts` & `sqlite-ledger.ts` | Implements email deduplication/cooldown manually in `fraise_audit_ledger` before calling the email tool; cannot attach VFS reports without embedding content in JSON-RPC. | No native `idempotencyKey`, no `sandbox: true` staging mode, no VFS-path attachment resolver, and no delivery/bounce log lookup tool. |
| `lib/integrations/mariadb.ts` (`extractMariaDbAliases`, `syncFirestoreSnapshotToMariaDb`) | Parses flat arrays, nested wrapper objects, and PHP associative-object maps for `papihost_workspace_mariadb_list`; runs 1 sequential RPC call per upserted BI row (`fraise_bi_*`) and falls back to regex read-only checks on `papihost_workspace_mariadb_query`. | No atomic `mariadb_batch` transaction tool, no explicit `readOnly` query mode flag, and `papihost_workspace_mariadb_list` requires exact `member_id` grant binding (`DEFAULT_MCP_MEMBER_ID` override when `papihost_whoami` differs). |
| `app/api/integrations/backups/cron/route.ts` & `lib/mcp/default-server.ts` | Relies on external schedulers to trigger daily backups and in-memory maps (`cachedDiscovery`, rate limiters) that reset across Cloud Run cold starts/replicas. | No built-in Cron/Webhook scheduler or SQLite-backed TTL KV / atomic counter (`kv_incr`). |

---

## 1.5 Live `papihost-php-mcp` v1.3.0 Snapshot & Shipped F.R.A.I.S.E. Capabilities

F.R.A.I.S.E. is now directly adapted to the live **`papihost-php-mcp` v1.3.0** tool surface (`20` tools, `2` prompts, protocol `2025-03-26`) on `https://applh.com/mcp`:

| Feature Shipped in F.R.A.I.S.E. | Remote `papihost-php-mcp` Tools Used | Notes & Diagnostics |
| :--- | :--- | :--- |
| **Auto Workspace Identity** | `papihost_whoami` | Automatically resolves `member_id` for member tokens during discovery; configurable via `DEFAULT_MCP_MEMBER_ID` for `root_admin` tokens. |
| **MariaDB Explorer & BI Tab** (`/[locale]/admin/integrations`) | `papihost_workspace_mariadb_list`, `papihost_workspace_mariadb_query` | Lists granted aliases (with an auto-expanding raw JSON diagnostic box showing exact `member_id` and response when `count: 0`), browses tables/schemas (`mode: "tables" | "describe"`), runs 5 curated BI presets & validated read-only SQL, and exports formula-safe CSV to browser or VFS `reports/`. |
| **Zero-PII Firestore → MariaDB BI Sync** | `papihost_workspace_mariadb_query` | Idempotently provisions and upserts `fraise_bi_sync_runs`, `fraise_bi_profiles`, `fraise_bi_missions`, `fraise_bi_articles`, and `fraise_bi_posts` using parameterized `INSERT ... ON DUPLICATE KEY UPDATE` (`dryRun: true` default, strictly zero PII). |
| **SQLite Ops Ledger & Reports** | `papihost_workspace_db_list`, `_db_create`, `_db_query` | Persists `fraise_audit_ledger` in `fraise_ops` and powers read-only BI views & CSV exports. |
| **Zero-PII Partial Backups** | `papihost_workspace_db_create`, `_db_query`, `papihost_workspace_vfs_write` | Stores named `fraise.backup.v1` snapshots in `fraise_backups` (manual + `BACKUP_CRON_SECRET` cron) with `firestore.rules`-enforced restores. |
| **Virtual File Storage (VFS)** | `papihost_workspace_vfs_list`, `_read`, `_write`, `_delete` | Confined to `briefs/`, `prompts/`, `reports/`, `templates/`, `backups/` with explicit `encoding: "utf-8"`. |
| **Bilingual Email & Admin Copilot** | `papihost_send_email` + discovered catalog | Dry-run-by-default bilingual templates and plan-then-approve Gemini Ops Copilot. |

> **Recommended MariaDB Upgrades for `papihost-php-mcp` v1.4+**:
> 1. Add `papihost_workspace_mariadb_batch` (atomic `START TRANSACTION ... COMMIT` accepting up to 250 parameterized statements) to make Firestore-to-MariaDB BI syncs atomic and 20× faster.
> 2. Add `read_only: true` enforcement (or a read-only MariaDB grant option) on `papihost_workspace_mariadb_query` with hard row limits and a `truncated: boolean` field.
> 3. Include grant metadata (`alias`, `database`, `privileges`, `read_only`) and diagnostic hints in `papihost_workspace_mariadb_list` so workspace admins can immediately distinguish an unassigned `member_id` from an inactive grant.

---

## 2. Prioritized Improvements Roadmap

### Tier 1 — Protocol & Contract Hardening (Eliminates Client Workarounds)

1. **Strict MCP `2025-03-26` Error & Output Contracts (`isError`, `structuredContent`, `outputSchema`)**
   - Always set `isError: true` when a tool fails, accompanied by machine-readable `structuredContent: { ok: false, code, message, details? }`.
   - Standardize typed error codes: `DB_NOT_FOUND`, `FILE_NOT_FOUND`, `CONFLICT`, `VALIDATION_ERROR`, `QUOTA_EXCEEDED`, `RATE_LIMITED`, `UNAUTHORIZED`, `FORBIDDEN`.
   - Return predictable `structuredContent` on every success (alongside concise `content[0].text` JSON) and publish `outputSchema` in `tools/list`:
     - SQLite query: `{ ok: true, database, columns, rows, rowCount, changes, truncated }`
     - VFS list: `{ ok: true, prefix, entries: [{ path, name, sizeBytes, sha256, mimeType, createdAt, updatedAt, isDirectory }], truncated }`
     - Email send: `{ ok: true, messageId, status, sandbox, deduplicated }`
   - Populate accurate MCP `annotations` (`readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`) on every tool so MCP hosts (Gemini CLI, Google ADK, F.R.A.I.S.E. Admin Copilot) can enforce human-in-the-loop approvals automatically.

2. **Native Server-Side `dryRun: true` Support**
   - Accept optional `dryRun?: boolean` on all write, delete, email, and scheduler tools.
   - When `dryRun: true`, execute full authentication, token scope checks, quota checks, path-confinement validation, recipient checks, and SQL prepare/syntax validation without mutating disk state or dispatching SMTP traffic.

3. **Discovery, Introspection & Read-Only MCP Resources**
   - Expose `GET /.well-known/mcp.json` advertising protocol version, transport endpoint, auth scheme, and capability summary.
   - Add a `server_status` / `auth_whoami` tool reporting active token scopes, disk/DB/VFS usage vs. quotas, daily email count vs. cap, and server version.
   - Expose standard MCP **Resources** so AI agents can inspect schemas and manifests read-only before constructing tool calls:
     - `mcp://health`
     - `mcp://quotas`
     - `mcp://sqlite/databases`
     - `mcp://sqlite/{db}/schema`
     - `mcp://vfs/{path}`

---

### Tier 2 — Upgrades to Existing Pillars (SQLite, VFS, Email)

4. **SQLite Upgrades**
   - **Atomic Transactions & Batch Writes (`sqlite_batch` / `sqlite_transaction`)**: Accept `database` and `statements: Array<{ sql: string, params?: Array<string | number | null> }>` executed atomically inside `BEGIN IMMEDIATE ... COMMIT`, rolling back completely on any statement failure. Enforce bounded statement counts (e.g. max 500) and payload size caps.
   - **Guaranteed Parameterized Binding**: Always advertise and execute true `?` / `:named` parameter binding in `inputSchema` so clients never interpolate SQL literals.
   - **Optional `autoCreate?: boolean`**: Allow safe auto-creation of a missing database within the caller token's allowed DB prefix in a single round-trip.
   - **Driver-Enforced Read-Only Explorer (`sqlite_query_readonly`)**: Open SQLite with `SQLITE_OPEN_READONLY` and `PRAGMA query_only = ON`, enforce a hard row cap (`limit`, `offset`, `truncated: boolean`) and statement timeout (e.g. 3–5 seconds). Eliminates injection risks for BI dashboards and AI copilots.
   - **DB Maintenance, Export & Search**:
     - `sqlite_info`: file size in bytes, WAL mode, tables, indexes, and approximate row counts.
     - `sqlite_backup_to_vfs`: hot-backup a database using SQLite's native Online Backup API (or gzipped SQL dump) directly into a scoped VFS path.
     - Optional **FTS5** full-text search (and/or **`sqlite-vec`**) for lightweight hybrid keyword + vector search without provisioning an external vector database.

5. **Virtual File Storage (VFS) Upgrades**
   - **Server-Side Token-Scoped Path Confinement & Quotas**: Bind each API token to allowed VFS prefixes (e.g. `fraise/*`) with hard per-tenant byte and file-count quotas, rejecting `..`, symlinks, null bytes, and control characters server-side.
   - **Rich Metadata, SHA-256 ETags & Optimistic Concurrency**: Return `sha256`, `sizeBytes`, `mimeType`, `createdAt`, `updatedAt` on `vfs_list` and `vfs_stat`. Support `ifMatch?: string` (SHA-256) and `overwrite?: boolean` on `vfs_write` to prevent concurrent agents from silently overwriting each other's changes (returning `CONFLICT` on mismatch).
   - **Binary/Base64 + Signed Short-Lived URLs**: Support MIME-allowlisted binary uploads/downloads (PDFs, images, `.json.gz` backup archives) and `vfs_presign_download` / `vfs_presign_upload` (short-lived HMAC-signed HTTPS URLs) so large files bypass JSON-RPC payload caps and LLM context windows.
   - **Search, Move, Prefix Delete & TTL**:
     - `vfs_search` (glob pattern + bounded text grep inside scoped prefix)
     - `vfs_move` (atomic rename/move inside scope)
     - `vfs_delete_prefix` (with mandatory `dryRun` preview option)
     - Optional `ttlSeconds` on `vfs_write` for automatic cleanup of ephemeral reports and temporary exports.

6. **Transactional Email Upgrades**
   - **Native `idempotencyKey` & Cooldown Deduplication**: Store sent idempotency keys in an internal ops SQLite table with TTL so retries or duplicate webhook triggers never double-send transactional emails.
   - **VFS-Linked Attachments**: Accept `attachments: Array<{ vfsPath: string, filename?: string, mimeType?: string }>` resolved server-side within the token's VFS scope—composing VFS and Email cleanly without shipping large base64 strings over JSON-RPC.
   - **Compliance, Deliverability & Staging Safety**:
     - Support `replyTo`, `cc`, `bcc`, and safe custom headers (`List-Unsubscribe`, `List-Unsubscribe-Post` for GDPR/RGPD compliance).
     - Add `sandbox?: boolean` (or token-level `email:sandbox` policy) that validates, renders, and logs the email without dispatching via SMTP—ideal for staging environments and automated CI tests.
     - Add `email_list_logs` / `email_status` returning zero-PII masked recipients, `messageId`, SMTP/provider response status, latency, and bounce/failure metadata.

---

### Tier 3 — New Serverless Primitives (Multi-App Hosting Force Multipliers)

7. **Multi-Tenant Scoped API Tokens**
   - Replace single-tier bearer tokens with policy-scoped tokens so one `applh.com/mcp` deployment can isolate multiple apps and environments safely:
     ```json
     {
       "tenant": "fraise-prod",
       "scopes": [
         "sqlite:fraise_*:rw",
         "vfs:fraise/*:rw",
         "email:send:100/day",
         "kv:fraise/*:rw",
         "schedule:fraise_*:rw"
       ],
       "quotas": {
         "vfsMaxBytes": 104857600,
         "sqliteMaxDbBytes": 52428800
       }
     }
     ```
   - Staging tokens can be restricted to `sqlite:fraise_staging_*:rw`, `vfs:fraise-staging/*:rw`, and `email:sandbox` with zero risk to production data.

8. **Distributed KV / TTL Cache & Atomic Counters (`kv_get`, `kv_set`, `kv_incr`, `kv_delete`)**
   - SQLite-backed key-value store with `ttlSeconds` expiry and atomic increment (`kv_incr` with sliding/fixed window TTL).
   - Gives stateless Next.js / Cloud Run applications shared distributed rate limiting, idempotency locks, feature flags, and cross-instance caching without deploying Redis.

9. **Lightweight Cron Scheduler & Signed Outbound Webhooks (`schedule_*`, `webhook_send`)**
   - Schedule recurring HTTPS webhooks (`schedule_create`, `schedule_list`, `schedule_run_now`, `schedule_delete`) or internal maintenance jobs.
   - Enforce strict SSRF protection (HTTPS-only, private/link-local/cloud-metadata IP blocklist), sign payloads with HMAC-SHA256 (`X-MCP-Signature`), apply bounded exponential retry backoff, and log run outcomes in an inspectable SQLite history table.

---

## 3. Concrete Use Cases

| Capability | F.R.A.I.S.E. Use Case | Broader Multi-App / AI Agent Use Case |
| :--- | :--- | :--- |
| **`sqlite_batch` (atomic tx)** | Save a complete 250-document Firestore zero-PII backup (`fraise_backups`) in **1–2 atomic RPC calls** instead of 250 sequential calls, preventing timeouts and half-written snapshots. | Bulk-ingesting ETL batches, evaluation datasets, or multi-row audit ledgers from serverless backends. |
| **`sqlite_query_readonly`** | Power `/[locale]/admin/integrations` SQL Explorer and the Gemini Ops Copilot with driver-enforced read-only access to `fraise_audit_ledger` and `fraise_backups`. | Allowing BI, support, or reporting agents to run ad-hoc `SELECT` analytics with zero risk of `DROP`/`UPDATE`. |
| **VFS `sha256` + `ifMatch` + `vfs_search`** | Multiple editorial agents collaborate on PromptCards (`prompts/`) and mission briefs (`briefs/`) without clobbering concurrent edits; search across stored templates by keyword. | Shared multi-agent scratchpads, versioned prompt registries, and searchable artifact repositories. |
| **Email `idempotencyKey` + VFS attachments + `sandbox`** | Dispatch weekly admin operational digests with CSV reports attached directly from `reports/`; test mission-application receipts safely in CI (`sandbox: true`); prevent duplicate emails on retry. | Automated billing receipts, onboarding emails, and staging verification without external email SaaS sprawl. |
| **Scoped Multi-Tenant Tokens** | Isolate F.R.A.I.S.E. staging (`fraise_staging_*`, `email:sandbox`) from F.R.A.I.S.E. production (`fraise_ops`, `fraise_backups`, live email) on the same server. | Hosting 5–20 independent AI Studio / Next.js projects on a single personal MCP server with strict blast-radius containment. |
| **KV + Atomic `kv_incr`** | Replace in-memory Next.js sliding-window rate limiters and notification cooldowns with durable cross-replica counters on Cloud Run. | Distributed rate limits, OAuth/CSRF state nonces, feature flags, and per-user AI token budgets. |
| **Cron Scheduler + Signed Webhooks** | Trigger `POST /api/integrations/backups/cron` nightly at 02:00 UTC automatically and send signed Discord/Slack ops alerts on backup or email failures. | Self-hosted recurring jobs, digest mailers, stale-data cleanup, and uptime monitors without external cron services. |
| **`sqlite_backup_to_vfs` + FTS5** | Export hot `.sqlite` disaster-recovery snapshots into `backups/` for one-click download; fast full-text search across audit history and archived articles. | Portable local-first search indexes and effortless point-in-time recovery for lightweight SaaS tools. |

---

## 4. Target Contract Examples (Reference Shapes)

### Standardized Error Envelope
```json
{
  "isError": true,
  "structuredContent": {
    "ok": false,
    "code": "DB_NOT_FOUND",
    "message": "SQLite database 'fraise_backups' does not exist.",
    "details": { "database": "fraise_backups", "hint": "Pass autoCreate: true or call sqlite_create_database." }
  },
  "content": [
    { "type": "text", "text": "{\"ok\":false,\"code\":\"DB_NOT_FOUND\",\"message\":\"SQLite database 'fraise_backups' does not exist.\"}" }
  ]
}
```

### Atomic `sqlite_batch` Request & Response
```json
// Request arguments
{
  "database": "fraise_backups",
  "autoCreate": true,
  "dryRun": false,
  "statements": [
    {
      "sql": "INSERT OR REPLACE INTO fraise_backup_snapshots (name, sha256, updated_at) VALUES (?, ?, ?)",
      "params": ["prod-2026-12-22", "9f86d081...", "2026-12-22T12:00:00.000Z"]
    },
    {
      "sql": "DELETE FROM fraise_backup_documents WHERE snapshot_name = ?",
      "params": ["prod-2026-12-22"]
    },
    {
      "sql": "INSERT INTO fraise_backup_documents (snapshot_name, collection, doc_id, sha256, payload_json) VALUES (?, ?, ?, ?, ?)",
      "params": ["prod-2026-12-22", "articles", "art-1", "a1b2c3...", "{...}"]
    }
  ]
}

// Response structuredContent
{
  "ok": true,
  "database": "fraise_backups",
  "executedStatements": 3,
  "totalChanges": 2,
  "rolledBack": false,
  "durationMs": 14
}
```

### VFS Optimistic Concurrency (`vfs_write`) & Email VFS Attachment (`send_email`)
```json
// vfs_write arguments
{
  "path": "fraise/prompts/fraise-prompt-pack.json",
  "content": "{...}",
  "ifMatch": "e3b0c44298fc1c149afbf4c8996fb924...",
  "ttlSeconds": 2592000,
  "dryRun": false
}

// send_email arguments
{
  "to": "admin@example.com",
  "subject": "[F.R.A.I.S.E.] Weekly Operations Digest",
  "text": "Attached is the weekly SQLite audit report.",
  "html": "<p>Attached is the weekly SQLite audit report.</p>",
  "idempotencyKey": "weekly-digest:2026-W52:admin",
  "sandbox": false,
  "headers": { "List-Unsubscribe": "<https://fraise.ai.studio/en/settings>" },
  "attachments": [
    { "vfsPath": "fraise/reports/audit-2026-W52.csv", "filename": "fraise-audit-W52.csv" }
  ]
}
```

---

## 5. Copy-Paste Prompt for AI Agents Working on the Default MCP Server Project

Hand the following prompt directly to an AI coding agent working inside the default MCP server (`applh.com/mcp`) repository:

```markdown
You are a senior backend & protocol engineer upgrading our Streamable HTTP MCP Server (`2025-03-26`) that provides shared backend primitives (SQLite, Virtual File Storage, Transactional Email, and operational utilities) to external web apps and autonomous AI agents.

### Context & Goals
First, inspect the existing repository structure, MCP transport layer, auth mechanism, registered tools, and tests. Preserve 100% backward compatibility with existing tool names and parameter shapes while upgrading the server in well-tested, incremental phases.

### Architectural & Security Non-Negotiables
1. **Strict MCP `2025-03-26` Compliance**:
   - Support Streamable HTTP (`POST /mcp`, JSON + SSE), `MCP-Protocol-Version` header negotiation, and `GET /.well-known/mcp.json`.
   - Every tool in `tools/list` MUST define:
     - Explicit `inputSchema` (strict validation) and `outputSchema`
     - Accurate MCP `annotations` (`readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`)
   - Every tool failure MUST return `isError: true` AND machine-readable `structuredContent: { ok: false, code, message, details? }` (using typed codes: `DB_NOT_FOUND`, `FILE_NOT_FOUND`, `CONFLICT`, `VALIDATION_ERROR`, `QUOTA_EXCEEDED`, `RATE_LIMITED`, `UNAUTHORIZED`, `FORBIDDEN`).
   - Every successful tool call MUST return consistent `structuredContent` alongside concise human-readable `content[0].text` JSON.
2. **Native `dryRun: true`**:
   - Support optional `dryRun?: boolean` on all mutating tools (SQLite writes, VFS writes/deletes, Email sends, KV/Cron mutations) that runs full auth, scope, quota, and schema validation without executing side effects.
3. **Multi-Tenant Scoped Security**:
   - Support scoped tokens (or token policy config) restricting allowed DB name prefixes, VFS path prefixes, email daily caps/sandbox mode, and allowed capabilities.
   - Enforce server-side path traversal protection (`..`, symlinks, null bytes, normalized POSIX paths) and constant-time token comparison.
   - Never leak secrets, raw stack traces, or full tokens in responses or logs.

### Implementation Roadmap (Execute & Test Phase by Phase)

#### Phase 1 — Protocol Hardening & Introspection
- Normalize all existing tool responses to include `structuredContent`, `isError: true` on failures, and `outputSchema` + `annotations` in `tools/list`.
- Add `server_status` / `auth_whoami` tool returning token scopes, configured limits/quotas, DB/VFS usage, and server version.
- Expose read-only MCP Resources (`mcp://sqlite/databases`, `mcp://sqlite/{db}/schema`, `mcp://vfs/{path}`, `mcp://quotas`) and `GET /.well-known/mcp.json`.

#### Phase 2 — SQLite Upgrades
- Ensure all SQLite query/exec tools advertise and execute true parameterized bindings (`params: (string | number | null)[]`) and optional `autoCreate?: boolean` (to create missing databases safely within token scope).
- Add `sqlite_batch` (or `sqlite_transaction`): accepts `database`, `statements: Array<{ sql, params? }>`, executes atomically inside `BEGIN IMMEDIATE ... COMMIT` with automatic `ROLLBACK` on any error, bounded by max statements/payload size.
- Add `sqlite_query_readonly`: opens the DB read-only (`PRAGMA query_only = ON`), enforces row caps (`limit`, `truncated: boolean`) and a statement timeout (e.g. 5s) so AI agents can run analytics queries safely.
- Add `sqlite_info` (tables, indexes, row counts, file size, WAL status) and `sqlite_backup_to_vfs` (safe SQLite backup API export into a scoped VFS path).

#### Phase 3 — Virtual File Storage (VFS) Upgrades
- Standardize VFS tool contracts (`vfs_list`, `vfs_stat`, `vfs_read`, `vfs_write`, `vfs_delete`, `vfs_move`, `vfs_search`) returning `{ path, name, sizeBytes, sha256, mimeType, updatedAt, isDirectory }`.
- Add optimistic concurrency (`ifMatch?: string` SHA-256 and `overwrite?: boolean`) and optional `ttlSeconds` expiry on `vfs_write`.
- Add base64/binary support with MIME/size caps and optional short-lived HMAC-signed download URLs (`vfs_presign_download`) for large artifacts.
- Enforce per-namespace/per-token byte and file-count quotas.

#### Phase 4 — Transactional Email Upgrades
- Add `idempotencyKey` (with configurable cooldown/dedup window stored in internal ops SQLite) to prevent duplicate sends on retries.
- Support `replyTo`, custom safe headers (e.g., `List-Unsubscribe`), `sandbox?: boolean` (renders & logs without SMTP delivery), and `attachments: Array<{ vfsPath, filename? }>` resolved directly from scoped VFS.
- Add `email_list_logs` / `email_status` (zero-PII masked recipients, `messageId`, status, timestamp, latency).

#### Phase 5 — Serverless Primitives (KV & Cron/Webhooks)
- Add SQLite-backed KV tools (`kv_get`, `kv_set` with `ttlSeconds`, `kv_incr` with atomic TTL window, `kv_delete`) scoped by token prefix for distributed rate-limiting and caching.
- Add lightweight scheduled webhook triggers (`schedule_create`, `schedule_list`, `schedule_run_now`, `schedule_delete`) with SSRF protection (HTTPS-only, private/metadata IP blocklist), HMAC-SHA256 request signing, retry backoff, and execution history.

### Deliverables & Verification Requirements
1. Before editing code, inspect the codebase and present a brief migration plan noting any existing tool names/schemas that must remain backward-compatible.
2. Implement changes with strict TypeScript/schema validation and clear modular separation.
3. Add automated unit + integration tests covering:
   - MCP handshake, `tools/list` (`outputSchema` + `annotations`), `resources/list`, and `isError: true` handling
   - SQLite parameterized queries, `sqlite_batch` rollback on mid-transaction failure, and `sqlite_query_readonly` blocking `INSERT`/`DROP`/`PRAGMA` writes
   - VFS path-traversal attacks, `ifMatch` conflict detection, and quota enforcement
   - Email `idempotencyKey` deduplication, `sandbox: true`, and VFS attachment resolution
   - KV TTL expiry / atomic `kv_incr`, and webhook SSRF blocking
4. Update the server's README / API docs with concrete JSON-RPC examples and client integration snippets.
5. Run the full test suite, linter, and build, and confirm all checks pass before finishing.
```

---

### Optional Focused Quick-Start Prompt (Phase 1 + Phase 2 Only)

If you prefer shipping the highest-impact improvements for F.R.A.I.S.E. first (standardized errors/outputs + atomic SQLite batching + driver-level read-only queries) before tackling VFS/Email/KV/Cron:

```markdown
Inspect our MCP server (`2025-03-26` Streamable HTTP) and implement Phase 1 (protocol hardening) and Phase 2 (SQLite upgrades) while preserving 100% backward compatibility with existing clients:

1. Ensure every failed tool call returns `isError: true` with `structuredContent: { ok: false, code, message }` and every successful tool call returns consistent `structuredContent`.
2. Add `outputSchema` and MCP `annotations` (`readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`) to all tools in `tools/list`, plus `GET /.well-known/mcp.json` and an `auth_whoami` / `server_status` tool.
3. Upgrade SQLite tools to guarantee true `?` parameterized `params` binding and optional `autoCreate: true` within token scope.
4. Add `sqlite_batch` (atomic `BEGIN IMMEDIATE ... COMMIT` with automatic `ROLLBACK` on error for up to 500 parameterized statements) and `sqlite_query_readonly` (`SQLITE_OPEN_READONLY` + `PRAGMA query_only = ON`, row limit + `truncated` flag, 5s timeout).
5. Add automated tests covering error envelopes, `sqlite_batch` rollback atomicity, and `sqlite_query_readonly` write blocking, then run lint, tests, and build.
```
