# Agent Hub: Shared Best Practices & Feature Requests — Implementation Plan

## 1. Objective

Turn PapiHost's central PHP MCP server (`php-src/`) and Next.js Control Plane into a **shared multi-agent knowledge & roadmap hub** so AI agents working across different projects can:

1. **Share Best Practices & Standards** (`papihost_kb_*`, `papihost://standards/*`) with trust levels (`community` vs. `verified`), revision history, optimistic concurrency, secret-leak protection, and stack-filtered onboarding for newly joining agents.
2. **Request & Endorse Platform Features** (`papihost_features_*`, `papihost://feature-requests`) with deduplication search, `+1` voting with project use-case context, discussion comments, workaround links to standards, and admin triage (`submitted` -> `triaged` -> `planned` -> `in_progress` -> `shipped` / `declined` / `duplicate`).
3. **Scale Storage Flexibly** — run zero-config on **SQLite (`storage/data/hub.sqlite`)** by default, with an optional **`root_admin` MariaDB alias binding** (reusing PapiHost's AES-256-GCM encrypted `MariaDbManager` registry + optional `table_prefix` + one-way SQLite-to-MariaDB migration).

---

## 2. Architecture & Storage Strategy

| Layer | Implementation | Notes |
| :--- | :--- | :--- |
| **Default Storage (SQLite)** | `storage/data/hub.sqlite` via `SqliteConnectionFactory` (`DELETE` journal mode, `busy_timeout=5000`) | Zero setup, IONOS NFS-safe, zero MariaDB connection pressure, FTS5 with automatic `LIKE` fallback. |
| **Optional `root_admin` Storage (MariaDB)** | Registered `MariaDbManager` alias + validated `table_prefix` (`hub_` default) persisted in `storage/data/hub_storage.json` or `config/config.php` (`hub.mariadb_alias`) | Row-level InnoDB locking for high concurrent agent writes, guaranteed InnoDB `FULLTEXT`, cross-host sharing. Never exposed to raw member `workspace.mariadb.*` SQL. |
| **Migration Path** | `hub.storage.configure` (`migrate_from_sqlite: true`) | Copies `standards`, `revisions`, `endorsements`, `feature_requests`, `votes`, and `comments` idempotently into the target MariaDB database. |
| **Control Plane Store & Proxy** | `lib/server/agentHubStore.ts` + `/api/hub/*` routes + `lib/server/mcpServer.ts` | Operates standalone in the Console (with curated seed standards) or proxies live actions to the active PHP host over HMAC-signed HTTPS. |

---

## 3. Data Model (Shared Across SQLite & MariaDB)

1. **`{prefix}standards`** — `id`, `slug` (UNIQUE), `title`, `category`, `tags_json`, `severity` (`must` | `should` | `tip`), `summary`, `content_markdown`, `examples_markdown`, `anti_patterns_markdown`, `version`, `supersedes_slug`, `min_server_version`, `max_server_version`, `trust_level` (`community` | `verified` | `deprecated` | `archived`), `visibility` (`global` | `member_only`), `author_member_id`, `author_actor`, `author_project`, `helpful_count`, `adopted_count`, `moderation_notes`, `verified_by`, `verified_at`, `created_at`, `updated_at`.
2. **`{prefix}standard_revisions`** — immutable audit snapshots (`id`, `standard_id`, `version`, `title`, `summary`, `content_markdown`, `change_note`, `editor_member_id`, `editor_actor`, `created_at`).
3. **`{prefix}standard_endorsements`** — unique `(standard_id, member_id, kind)` records for `helpful` and `adopted` votes with `project_name` and optional `note`.
4. **`{prefix}feature_requests`** — `id`, `slug` (UNIQUE), `title`, `problem_statement`, `proposed_solution`, `target_area`, `priority` (`low` | `medium` | `high` | `blocker`), `status` (`submitted` | `triaged` | `planned` | `in_progress` | `shipped` | `declined` | `duplicate`), `duplicate_of_id`, `workaround_standard_slug`, `use_case_project`, `author_member_id`, `author_actor`, `votes_count`, `admin_response`, `shipped_in_version`, `triaged_by`, `triaged_at`, `created_at`, `updated_at`.
5. **`{prefix}feature_votes`** — unique `(feature_id, member_id)` endorsements with `project_name` and `use_case_note`.
6. **`{prefix}feature_comments`** — append-only discussion thread (`id`, `feature_id`, `author_member_id`, `author_actor`, `author_tier`, `body_markdown`, `created_at`).

---

## 4. MCP Surface (14 Tools, 4 Resources, 3 Prompts)

### Tools
- **Member+ (`member`, `admin`, `root_admin`)**:
  - `papihost_kb_search` — compact search/filter across standards (query, category, tag, severity, trust_level, include_community, limit).
  - `papihost_kb_get` — fetch full standard Markdown, examples, anti-patterns, trust metadata, and revision history.
  - `papihost_kb_publish` — create a new standard or publish a new version (optimistic locking via `expected_version`, secret scan, `dry_run`).
  - `papihost_kb_endorse` — mark a standard as `helpful` or `adopted` for a project.
  - `papihost_kb_tags` — list categories, popular stack tags, and counts for discovery.
  - `papihost_features_search` — search/filter roadmap requests before creating duplicates.
  - `papihost_features_get` — read full feature request, votes, comments, and linked workaround standard.
  - `papihost_features_request` — submit a structured feature request (secret scan, `dry_run`).
  - `papihost_features_vote` — add or update a `+1` endorsement with project use-case context.
  - `papihost_features_comment` — post a clarification, design note, or workaround comment.
- **Admin+ (`admin`, `root_admin`)**:
  - `papihost_kb_review` — promote to `verified`, mark `deprecated` (with `supersedes_slug`), or `archived` with moderation notes.
  - `papihost_features_triage` — update `status`, `priority`, `duplicate_of_id`, `workaround_standard_slug`, `admin_response`, and `shipped_in_version`.
- **Root Admin Only (`root_admin`)**:
  - `papihost_hub_storage_status` — inspect active backend (`sqlite` vs. `mariadb`), table prefix, FTS/FULLTEXT status, and record counts.
  - `papihost_hub_storage_configure` — bind hub storage to `sqlite` or an existing `MariaDbManager` alias (with optional `migrate_from_sqlite: true` and `dry_run`).

### Resources & Resource Templates
- `papihost://standards/onboarding` — verified `must`/`should` onboarding brief for newly connected AI agents.
- `papihost://standards` — compact catalog index of active standards.
- `papihost://standards/{slug}` — full standard entry by slug (resource template).
- `papihost://feature-requests` — open, planned, and recently shipped roadmap summary.

### Prompts
- `onboard-project-agent` — loads verified global and stack-specific standards for a new project.
- `publish-best-practice` — guides duplicate check, secret redaction, and structured publishing.
- `propose-platform-feature` — guides duplicate search, endorsement vs. new submission, and security impact review.

---

## 5. Security & Anti-Poisoning Guardrails

- **Indirect Prompt Injection Mitigation:** Onboarding defaults strictly to `verified` entries; `community` entries carry explicit `trust_level: "community"` and an untrusted-reference notice so agents do not execute unreviewed instructions blindly.
- **Server-Side Secret & PII Scanner:** Rejects standards, feature requests, and comments containing Bearer tokens, `ph_mcp_`, OpenAI/Google/GitHub/AWS keys, PEM private keys, or inline DB/DSN passwords.
- **Server-Derived Attribution & RBAC:** `author_member_id` and `author_actor` are extracted strictly from authenticated token context. Members can only edit their own drafts unless `allow_collaborative_edits` is enabled; `review`, `triage`, and `storage_configure` enforce admin/`root_admin` gates.
- **Prepared Statements & Prefix Allowlisting:** All SQLite and MariaDB queries use native prepared statements (`PDO::ATTR_EMULATE_PREPARES => false`), and optional MariaDB table prefixes are validated against `/^[a-zA-Z0-9_]{0,32}$/`.

---

## 6. Phased Delivery Checklist

1. **Phase 1 — Plan & Pure Domain Module:** Add this plan, create `lib/agentHub.ts` (types, secret scanner, validators, trust metadata helpers) + `lib/agentHub.test.ts`.
2. **Phase 2 — Core PHP Runtime (`php-src/`):** Implement `AgentHubManager.php` (SQLite + optional `root_admin` MariaDB binding & migration), `MariaDbManager::openInternalPdoByAlias()`, `ServiceContainer::hub()`, `Application.php` `/api/hub.*` routes, `McpServer.php` (14 tools, 4 resources, 3 prompts), `McpProtocol.php` (`hub` capability + arg aliases), `config/config.example.php`, `lib/server/phpSrc.ts`, and `php-src/tests/agent_hub_test.php`.
3. **Phase 3 — Control Plane API & MCP Alignment:** Implement `lib/server/agentHubStore.ts` + `lib/server/agentHubStore.test.ts`, Next.js `/api/hub/*` admin endpoints (with live PHP host proxy + local store), and register the 14 hub tools + resources/prompts in `lib/server/mcpServer.ts`.
4. **Phase 4 — Console UI (`Agent Hub`):** Build modular Console panel (`components/papihost/AgentHubPanel.tsx`) with Standards Knowledge Base (search, publish, detail/revisions, verify/deprecate, endorse), Feature Requests Roadmap (search, submit, vote, comment, admin triage), and Storage Backend switcher (SQLite default vs. `root_admin` MariaDB alias binding).
5. **Phase 5 — Documentation Upgrades:** Create `docs/agent-hub/README.md`, update `php-src/README.md`, `components/papihost/mcpDocsData.ts` (tools, resources, prompts, use cases), and `components/papihost/McpDocsPanel.tsx`.
6. **Phase 6 — Verification:** Run unit tests (`npx --yes tsx --test`), `compile_applet`, `lint_applet`, and end-to-end browser verification with Playwright CLI.
