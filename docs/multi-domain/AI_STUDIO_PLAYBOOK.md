# Google AI Studio Multi-Conversation Playbook (Multi-Domain Management)

This playbook governs how to design, extend, and deliver multi-domain features for PapiHost across separate Google AI Studio conversations without context drift, regressions, or ambiguous back-and-forth.

---

## 1. Mandatory Agent Questioning & Decision Protocol

Paste this exact rule into the **System Instructions** of every Google AI Studio conversation (it is also embedded inside every sprint prompt in `AGILE_IMPLEMENTATION_PLAN.md`):

```text
AGENT QUESTIONING PROTOCOL (MANDATORY):
Whenever you encounter an ambiguity, architectural trade-off, or user preference
decision, DO NOT ask bare open-ended or yes/no questions.
Instead, for EVERY question, present 2–3 concrete candidate solutions using this
exact structure:

### Question [N]: [Short Decision Title]
| Option | Pros | Cons |
| :--- | :--- | :--- |
| **A. [Solution Name]** | [Concrete IONOS / UX / maintenance benefits] | [Concrete trade-offs or limitations] |
| **B. [Solution Name]** | [...] | [...] |
| **C. [Optional Alternative]** | [...] | [...] |

- **Recommendation**: **Option [X]** — [1–2 sentence rationale tailored to PapiHost & IONOS shared hosting].
- **Default**: Replying "Ok for recommendations" applies all recommended choices automatically.
```

---

## 2. Best Practices for Adding New Features to Multi-Domain

When extending PapiHost Multi-Domain (e.g., Phase 2 `zip_site`, or future modes like custom redirects, edge headers, or scheduled archive sync), follow this checklist in every AI Studio build cycle:

1. **Extend via New Mode Handler, Never Fork `FrontController`**
   - Add a new `DomainRecord::MODE_*` constant + dedicated handler class under `php-src/src/Domains/` that returns the same response-plan structure (`status`, `headers`, `sendBody`, `file_path`/`body`, `cached_path`).
   - Keep `FrontController::prepareFrontSiteResponse()` as a thin dispatcher (< 15 lines per mode).
2. **Design Additive SQLite Migrations First (Sprint 1 of Any New Phase)**
   - Never assume a blank database. Existing IONOS deployments already hold live `domains.sqlite` records.
   - Always check `PRAGMA table_info(domains)` and run idempotent `ALTER TABLE domains ADD COLUMN ...` with backward-compatible defaults.
3. **Separate Security-Critical Backend Sprints from UI Sprints**
   - In Google AI Studio, combining binary archive parsing / filesystem security (`ZipArchive`, `realpath()`, `PublicPageCache`) with large React UI edits (`DomainsPanel.tsx`) in one turn degrades audit rigor.
   - Always isolate **Storage/Validation** (Security Build Mode), **Runtime Delivery** (Security Build Mode), **API/MCP Wiring** (Build Mode), and **Console UI** (Build Mode) into separate conversations.
4. **Lock the JSON API Contract in `ARCHITECTURE.md` & `PROJECT_STATE.md`**
   - Before starting the Next.js UI sprint (e.g., Sprint 11), record the exact request/response payloads and PHP method signatures from the PHP sprints (Sprints 7–10) in `PROJECT_STATE.md`. That lets the UI conversation attach only 4–5 files and still match the PHP backend field-for-field.
5. **Respect Shared-Hosting Budgets (Inodes, RAM, Timeouts, `post_max_size`)**
   - Prefer **1-inode archive storage + lazy Tier-1 `PublicPageCache`** over bulk disk extraction.
   - Chunk any binary upload > 1.5 MB (base64 chunks -> `domains.zip.stage`) and add long-running actions to `isLongRunning` (`60000 ms`) in `lib/server/phpClient.ts`.
   - Stream files in `64 KB` chunks; never `file_get_contents()` an unbounded ZIP entry into PHP RAM.
6. **Enforce Three-Layer Parity on Every New Action**
   - PHP REST (`Application.php`) + Root-Admin MCP (`McpServer::ROOT_ADMIN_ONLY_TOOLS`) + Next.js Bridge (`lib/server/phpClient.ts` `ALLOWED_PHP_ACTIONS` & `WRITE_ACTIONS`).

---

## 3. Golden Rules for Multi-Conversation Continuity

1. **One Sprint = One Focused Conversation**
   - Keep each conversation bounded to 2–5 files and one clear verification gate.
2. **Anchor Turn 1 Context (Minimal Attachment Rule)**
   - Paste the **Agent Questioning Protocol** in System Instructions and attach only:
     1. `docs/multi-domain/ARCHITECTURE.md`
     2. `docs/multi-domain/PROJECT_STATE.md`
     3. Only the specific existing source files modified or imported in the current sprint (avoid attaching unrelated panels or legacy tests).
3. **Update `PROJECT_STATE.md` Before Closing Each Sprint**
   - Every sprint ends with a compact `PROJECT_STATE.md` handoff block: new files, exact public signatures, SQLite columns/config keys added, and verification commands run.
4. **Verify Locally Before Advancing**
   - PHP sprints: `php -l` on touched files + `php php-src/tests/multi_domain_test.php` (PHP 8.1+).
   - Next.js sprints: `node --test lib/domainValidation.test.ts` + `npm run build` + `npm run lint`.

---

## 4. Recommended Google AI Studio Modes & Settings

| Mode Label | When to Use | Recommended AI Studio Settings |
| :--- | :--- | :--- |
| **Architecture & Planning Mode** | Locking decisions (e.g., Q8–Q11) & upgrading `docs/multi-domain/` | Thinking: **High** • Temperature: **0.2** |
| **Build / Code Mode** | Sprints 1, 2, 4, 5, 7, 10, 11 (schema, API/MCP wiring, Console UI) | Thinking: **Medium** • Temperature: **0.2** |
| **Security Build Mode** | Sprints 3, 8, 9 (reverse proxy guards, ZIP staging/inspection, lazy `ZipSiteHandler`) | Thinking: **High** • Temperature: **0.1–0.2** |
| **Review & Audit Mode** | Sprints 6, 12 (adversarial security audit, E2E test fixtures, IONOS runbook) | Thinking: **High** • Temperature: **0.1** |
| **Debug Mode** | Fixing IONOS HTTP 500/502/403, ZIP extraction errors, or `.htaccess` routing | Thinking: **High** • Temperature: **0.1** • Include exact `curl -i` output |

---

## 5. Coding Standards Enforced Across All Conversations

- **PHP Runtime**: PHP `8.1+`, `declare(strict_types=1);`, zero Composer dependencies (`pdo_sqlite`, `zip`, `curl`, `json`, `openssl`, `fileinfo`).
- **Namespace**: `PapiHost\Domains` in `php-src/src/Domains/` (auto-discovered by `php-src/bootstrap.php`).
- **IONOS Safety**: SQLite `PRAGMA journal_mode = DELETE`, `PRAGMA busy_timeout = 5000`, atomic dot-temp + `rename()` writes, `64 KB` streaming I/O, no `exec()`/`shell_exec()`, no `mod_proxy` dependency, 1-inode archive storage outside `public/`.
- **Root Admin RBAC**: Domain CRUD, ZIP upload/inspect/publish/docroot switching, and cache purge are restricted strictly to Root Admin (`HMAC /api/domains.*` and `ROOT_ADMIN_ONLY_TOOLS` on `/mcp`).
- **Next.js Console**: TypeScript strict mode, Tailwind CSS utility styling, icons strictly from `lucide-react`, pure validation/tree helpers unit-tested via `node:test`.
