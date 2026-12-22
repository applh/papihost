# Google AI Studio Multi-Conversation Playbook (Multi-Domain Management)

This playbook governs how to run each sprint or maintenance task for PapiHost Multi-Domain Management across separate Google AI Studio conversations without context drift or ambiguous back-and-forth.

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

## 2. Golden Rules for Multi-Conversation Continuity

1. **One Sprint = One Focused Conversation**
   - Keep each conversation bounded to a single sprint's classes and tests.
2. **Anchor Turn 1 Context**
   - Paste the **Agent Questioning Protocol** in System Instructions and attach only:
     1. `docs/multi-domain/ARCHITECTURE.md`
     2. `docs/multi-domain/PROJECT_STATE.md`
     3. Only the specific existing source files modified or imported in the current sprint.
3. **Update `PROJECT_STATE.md` Before Closing**
   - Every sprint ends with a compact `PROJECT_STATE.md` update block (new files, exact public signatures, config keys, and verification commands).
4. **Verify Locally Before Advancing**
   - Run `php -l` and `php php-src/tests/multi_domain_test.php` (on PHP 8.1+) plus `npm run build` / `npm run lint` for Console changes before starting the next sprint.

---

## 3. Recommended Google AI Studio Modes & Settings

| Mode Label | When to Use | Recommended AI Studio Settings |
| :--- | :--- | :--- |
| **Build / Code Mode** | Sprints 1, 2, 4, 5 (stores, handlers, API, MCP, Console UI) | Thinking: **Medium** • Temperature: **0.2** |
| **Security Build Mode** | Sprint 3 (PHP cURL reverse proxy & network guards) | Thinking: **High** • Temperature: **0.1–0.2** |
| **Review & Audit Mode** | Sprint 6 (security audit, E2E regression, IONOS runbook) | Thinking: **High** • Temperature: **0.1** |
| **Debug Mode** | Fixing IONOS HTTP 500/502/403 or `.htaccess` routing issues | Thinking: **High** • Temperature: **0.1** • Include exact `curl -i` output |

---

## 4. Coding Standards Enforced Across All Conversations

- **PHP Runtime**: PHP `8.1+`, `declare(strict_types=1);`, zero Composer dependencies (`pdo_sqlite`, `curl`, `json`, `openssl`, `fileinfo`).
- **Namespace**: `PapiHost\Domains` in `php-src/src/Domains/` (auto-discovered by `php-src/bootstrap.php`).
- **IONOS Safety**: SQLite `PRAGMA journal_mode = DELETE`, `PRAGMA busy_timeout = 5000`, atomic `temp + rename()` writes, no `exec()`/`shell_exec()`, no `mod_proxy` dependency.
- **Root Admin RBAC**: Domain CRUD and cache purge are restricted strictly to Root Admin (`HMAC /api/domains.*` and `ROOT_ADMIN_ONLY_TOOLS` on `/mcp`).
