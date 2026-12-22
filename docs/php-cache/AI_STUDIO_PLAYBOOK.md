# Google AI Studio Multi-Conversation Playbook

This playbook explains how to execute the 6-sprint agile plan across separate Google AI Studio conversations while maintaining strict code consistency with `php-src` (`PapiHost`).

---

## 1. Golden Rules for Multi-Conversation Continuity

1. **One Sprint = One Focused Conversation**
   - Avoid mixing unrelated features in the same chat. Each sprint produces self-contained classes plus a standalone CLI test script (`tests/sprintN_test.php`).
2. **Always Anchor Context at Turn 1**
   - At the start of each new conversation, attach or paste:
     1. `/docs/php-cache/ARCHITECTURE.md`
     2. `/docs/php-cache/PROJECT_STATE.md`
     3. Only the previously built files directly imported by the current sprint (keeps context lean and sharp).
3. **Update `PROJECT_STATE.md` Before Closing Each Conversation**
   - Every sprint prompt instructs the model to emit a compact `PROJECT_STATE.md` delta (new files, exact class/method signatures, config keys added, test results) and the **Next Prompt & Mode**.
   - Paste that delta into `/docs/php-cache/PROJECT_STATE.md` before starting the next conversation.
4. **Verify Locally with PHP CLI Before Moving On**
   - Run `php -l` (syntax check) and `php php-src/tests/sprintN_test.php` after each sprint before advancing to the next sprint.

---

## 2. Recommended Google AI Studio Modes & Settings

| Mode Label (used in handoffs) | When to Use | Recommended AI Studio Settings |
| :--- | :--- | :--- |
| **Build / Code Mode** | Sprints 1–5 (implementing PHP classes, `.htaccess`, tests) | Model: Gemini Pro / Flash Thinking • Thinking: **Medium** • Temperature: **0.1–0.2** |
| **Review & Audit Mode** | Sprint 6 (security audit, IONOS NFS/SQLite edge cases, deployment runbook) | Model: Gemini Pro Thinking • Thinking: **High** • Temperature: **0.2** |
| **Debug Mode** | Whenever a CLI test fails or IONOS returns unexpected 500/403/header behavior | Model: Gemini Pro Thinking • Thinking: **High** • Temperature: **0.1** • Paste exact error + `curl -i` output |

---

## 3. Standard End-of-Conversation Handoff Format

Every conversation in this plan ends with three blocks:
1. **Completed Files & Verification Checklist** (exact file paths + CLI command to run tests)
2. **`PROJECT_STATE.md` Update Block** (copy-pasteable markdown summarizing completed sprint and exact public method signatures)
3. **Next Prompt & Mode** (exact AI Studio mode/settings + ready-to-paste prompt for the next sprint)

---

## 4. Coding Standards Enforced Across All Conversations

- **PHP Version**: PHP `8.1+` strict typing (`declare(strict_types=1);`), compatible with `php-src/README.md`.
- **Dependencies**: Zero Composer packages — standard PHP extensions only (`json`, `openssl`, `pdo_sqlite`, `zip`, `fileinfo`).
- **Namespace**: `PapiHost\Cache` in `php-src/src/Cache/` (auto-discovered by `php-src/bootstrap.php`).
- **Security**: Never bypass `PapiHost\Security` principles; never store private files under `php-src/public/`; always perform atomic disk writes (`temp` + `rename()`).
- **IONOS Safety**: Default to SQLite `PRAGMA journal_mode = DELETE`; avoid `mod_xsendfile`, Redis, APCu, or shell `exec()` calls.
