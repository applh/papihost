# Agile Implementation Plan — PapiHost Domain Forms (Phase 3)

Each sprint builds cleanly on PapiHost's existing Multi-Domain Phase 1 (`single_html`, `proxy`) and Phase 2 (`zip_site`) infrastructure while preserving DocumentRoot isolation, `0 ms` Apache Tier-1 caching, PHP 8.1+ zero-dependency compatibility, and strict Root Admin RBAC.

---

## Roadmap Overview

| Sprint | Status | Focus | Key Deliverables | Acceptance Criteria |
| :---: | :---: | :--- | :--- | :--- |
| **1** | Implemented | Standard Form JSON Schema v1 & Dual Validators | `docs/domain-forms/*`, `SCHEMA_V1.json`, `php-src/src/Forms/FormSchemaValidator.php`, `lib/formSchema.ts` + `lib/formSchema.test.ts` | Identical validation rules, `visible_when` evaluation, alias-only constraints, open-redirect blocking, and `public`-only projection stripping in both PHP and TypeScript (`node:test` green). |
| **2** | Implemented | Per-Domain Form Storage, ZIP Discovery & Proxy Sync | `php-src/src/Forms/FormStore.php`, `php-src/src/Forms/FormManager.php`, `DomainManager` publish/delete hooks, `config.example.php` `forms` config | Discovers `.papihost/forms/*.json` inside `site.zip` with 1-inode safety; syncs proxy origin forms via `ProxySecurityGuard` + IP pinning; persists submissions lazily in `storage/domains/<host>/forms.sqlite` (`journal_mode=DELETE`). |
| **3** | Implemented | Public Form Runtime (`/_forms/*`), Web Component & Backend Pipeline | `php-src/src/Forms/FormRuntimeHandler.php`, `FrontController.php` `/_forms/*` routing, `public/.htaccess` cache exclusions | Serves `/_forms/runtime.js` (safe Light-DOM `<papihost-form>`), stripped `/_forms/<id>.json`, stateless HMAC `/_forms/token`, and `POST /_forms/<id>/submit` executing `save_db`, `send_email` (`MailService`), and `webhook` (`ProxySecurityGuard`). |
| **4** | Implemented | Root Admin REST API, Native PHP MCP Tools & `phpClient` Bridge | `Application.php` `domains.forms.*` actions, `McpServer.php` `papihost_forms_*` tools + `build-domain-form` prompt, `lib/server/phpClient.ts` | All 9 actions wired with parity across REST, `/mcp`, and Next.js bridge; write/PII tools denied to `member`/`admin` tiers and blocked on `read_only` hosts. |
| **5** | Implemented | Dual-Mount Visual Form Builder Webapp & Console Forms Panel | `app/forms-builder/page.tsx`, `components/forms/*` (`FormBuilderStudio`, `DomainFormsPanel`), `PapiHostApp.tsx` Forms nav, `php-src/src/Forms/FormBuilderPage.php` (`/forms-builder` on PHP management hosts) | Interactive builder with templates, field editor, `visible_when` rules, alias-based backend actions, live interactive preview with mock submit, JSON import/export, ZIP snippet download, and live PapiHost domain form management. |
| **6** | Implemented | Adversarial Security Suite, Unit Tests & Browser Verification | `php-src/tests/domain_forms_test.php`, `lib/formSchema.test.ts`, Playwright browser verification & build/lint sign-off | Verified against private-config leak, CSRF/token tamper, honeypot/rate-limit abuse, SSRF webhook/proxy sync, open redirect, XSS, and MCP RBAC escalation; TypeScript tests, build, lint, and UI journeys pass. |

---

## Sprint Breakdown & Acceptance Details

### Sprint 1 — Standard JSON Schema v1 & Dual Validators
- **Deliverables**:
  - `docs/domain-forms/SCHEMA_V1.json` — formal JSON Schema (`draft-2020-12`).
  - `php-src/src/Forms/FormSchemaValidator.php` — validates/normalizes form specs, strips `private` for public delivery, evaluates `visible_when` predicates, validates submitted payloads, and renders safe `{{field}}` templates.
  - `lib/formSchema.ts` & `lib/formSchema.test.ts` — TypeScript parity validator, templates (`contact`, `waitlist`, `quote`, `feedback`), embed/MCP code generators, and `node:test` unit suite.
- **Definition of Done**: Both validators reject invalid IDs, raw email/URL destinations in actions, unsafe redirect URLs (`https://evil.com`, `//evil.com`, `javascript:`), unknown field types/operators, and oversized schemas.

### Sprint 2 — Per-Domain Storage, ZIP Discovery & Proxy Sync
- **Deliverables**:
  - `php-src/src/Forms/FormStore.php` — atomic JSON file CRUD in `storage/domains/<host>/forms/` + lazy per-domain SQLite `storage/domains/<host>/forms.sqlite` (`form_submissions` + `form_rate_limits`).
  - `php-src/src/Forms/FormManager.php` — hybrid resolver (`override` → `site.zip` `.papihost/forms/<id>.json` → `proxy_sync`), `syncDomainForms()` for both `zip_site` and `proxy` (with `ProxySecurityGuard`), `getCapabilities()`, and `listSubmissions()`.
  - `php-src/src/Domains/DomainManager.php` — auto-discovers ZIP forms on `publishZip()` and removes domain form storage on `deleteDomain()`.
  - `php-src/config/config.example.php` — `forms` configuration section (`email_aliases`, `webhook_aliases`, quotas, `builder_enabled`).

### Sprint 3 — Public Form Runtime (`/_forms/*`) & Backend Action Pipeline
- **Deliverables**:
  - `php-src/src/Forms/FormRuntimeHandler.php`:
    - `GET /_forms/runtime.js` — zero-dependency Light-DOM `<papihost-form>` Custom Element using safe DOM methods (`createElement`/`textContent`), live validation, conditional `visible_when` visibility, automatic `/_forms/token` fetch, and accessible error/success feedback.
    - `GET /_forms/<id>.json` — stripped `public` projection + `version_hash` + `ETag`.
    - `GET /_forms/token` — stateless HMAC-SHA256 submit token bound to `host|form_id|ts|nonce`, `Cache-Control: no-store`.
    - `POST /_forms/<id>/submit` — Origin/Sec-Fetch-Site check, token + `min_submit_sec` + honeypot verification, rate-limit check, authoritative schema validation, and execution of `save_db` → `send_email` (`MailService`) → `webhook` (`ProxySecurityGuard` pinned cURL + HMAC signature).
  - `php-src/src/FrontController.php` & `php-src/public/.htaccess` — dispatch `/_forms/*` on managed domains and `/forms-builder` on `management_hosts` without interfering with `0 ms` cached pages.

### Sprint 4 — Root Admin REST API, MCP Tools & Next.js Bridge
- **Deliverables**:
  - `php-src/src/Application.php` — 9 `domains.forms.*` actions.
  - `php-src/src/McpServer.php` — 9 `papihost_forms_*` tools (`ROOT_ADMIN_ONLY_TOOLS` for domain mutations/submissions; read-only `schema`/`validate` helpers) + `build-domain-form` MCP prompt.
  - `lib/server/phpClient.ts` — allowlist and write-guard parity.

### Sprint 5 — Dual-Mount Visual Form Builder & Console Forms Panel
- **Deliverables**:
  - `app/forms-builder/page.tsx` + `components/forms/FormBuilderStudio.tsx` (modularized into field editor, backend pipeline editor, interactive live preview with local mock-submit runner, JSON/ZIP/embed/MCP exporter).
  - `components/forms/DomainFormsPanel.tsx` + `components/papihost/PapiHostApp.tsx` — Forms workspace inside `/console` for managing domain forms, syncing ZIP/proxy forms, inspecting submissions, and launching the visual builder.
  - `php-src/src/Forms/FormBuilderPage.php` — zero-dependency standalone HTML/JS Form Builder mounted directly at `/forms-builder` on PHP `management_hosts`.

### Sprint 6 — Security Testing & End-to-End Verification
- **Deliverables**:
  - `php-src/tests/domain_forms_test.php` — PHP CLI adversarial & functional test suite.
  - `lib/formSchema.test.ts` — TypeScript `node:test` verification.
  - Full build (`compile_applet`), lint (`lint_applet`), and live Chromium browser verification of `/forms-builder` and `/console`.
