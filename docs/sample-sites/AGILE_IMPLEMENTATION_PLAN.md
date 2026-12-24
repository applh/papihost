# Agile Implementation Plan — PapiHost Starter Sample ZIP Sites with Forms (Phase 4)

This plan delivers ready-to-publish, schema-validated starter ZIP archives with embedded `.papihost/forms/*.json` definitions so users can launch working form-powered static sites to any PapiHost PHP server in one click — while maintaining 1-inode archive storage, `0 ms` Apache Tier-1 caching, PHP 8.1+ zero-dependency compatibility, and strict Root Admin RBAC.

---

## Confirmed Architectural Decisions

| # | Decision | Adopted Choice | Rationale |
| :---: | :--- | :--- | :--- |
| **Q1** | **Sample Storage & Generation** | **Option A** — Source-controlled TypeScript templates + on-demand `JSZip` assembly + `GET /api/samples/[id]/zip` download route | Clean Git diffs, unit-tested against `validateFormSpec()`, customizable before publishing, zero binary repo bloat. |
| **Q2** | **Discovery & Publishing UX** | **Option A** — 4th **"Starter Samples"** tab inside `DomainZipPicker` (Console → Domains) + **Starter Sites** gallery inside `/forms-builder` | Eliminates download-then-reupload friction; reuses chunked `domains.zip.stage` → `inspect` → `publish` pipeline directly. |
| **Q3** | **Pre-Publish Customization** | **Option A** — Lightweight pre-publish customize bar *(Site Name, Tagline, Accent Color, Form Email Alias from live `domains.forms.capabilities`)* | Publishes branded, working sites in seconds while wiring real server aliases safely. |
| **Q4** | **ZIP Inspection & Nested Docroot Forms** | **Option A** — Recognize `.papihost/forms/*.json` as `detected_forms` (no dotfile warning) in PHP & TS + support `<zip_docroot>/.papihost/forms/` in `FormManager` | Removes confusing dotfile warnings on every form-enabled ZIP and enables multi-site / monorepo archives cleanly. |
| **Q5** | **v1 Starter Sample Catalog** | **Option A** — Curated 4-site pack *(SaaS Launch Waitlist, Multi-Page Agency Portfolio, Event Workshop RSVP w/ `/thanks/` Redirect, Multi-Form Support Hub)* | Exercises single-page, multi-page clean URLs, `visible_when` logic, PRG redirect mode, and multi-form discovery in one compact pack. |

---

## Roadmap Overview

| Sprint | Status | Focus | Key Deliverables | Acceptance Criteria |
| :---: | :---: | :--- | :--- | :--- |
| **1** | Implemented | PHP & TS ZIP Inspection Upgrade + Nested Docroot Form Discovery | `php-src/src/Domains/DomainZipService.php`, `php-src/src/Forms/FormManager.php`, `php-src/src/Forms/FormRuntimeHandler.php`, `lib/domainValidation.ts`, `components/papihost/types.ts` | `.papihost/forms/<slug>.json` is reported under `detected_forms` (never flagged as a skipped dotfile), while `.papihost/` remains strictly blocked from public static serving; `FormManager` discovers forms under `<zip_docroot>/.papihost/forms/` with archive-root fallback. |
| **2** | Implemented | Source-Controlled 4-Site Sample Catalog & Deterministic ZIP Builder | `lib/sampleSites.ts` | 4 distinctive, self-contained HTML/CSS starter sites (`saas-waitlist`, `agency-portfolio`, `event-rsvp`, `support-hub`) with customizable Site Name, Tagline, Accent Color, and safe email alias wiring; every embedded form JSON passes `validateFormSpec()`. |
| **3** | Implemented | Server Download API Route & Automated Verification Suites | `app/api/samples/[id]/zip/route.ts`, `lib/sampleSites.test.ts`, `lib/domainValidation.test.ts`, `php-src/tests/domain_forms_test.php` | `GET /api/samples/[id]/zip` validates inputs strictly, returns clean ZIP archives with `nosniff`/`no-store`; `node:test` verifies every template’s HTML, form JSON schema, customization escaping, ZIP entries, and `detected_forms` tree output; PHP test verifies nested docroot form discovery & `detected_forms`. |
| **4** | Implemented | Console `DomainZipPicker` "Starter Samples" Tab & Pre-Publish Customizer | `components/papihost/DomainZipPicker.tsx`, `components/forms/SampleSiteGallery.tsx` | 4th tab (**Starter Samples**) in `DomainZipPicker` fetches live `domains.forms.capabilities` email aliases, lets admins customize and 1-click stage/inspect/publish (or download `.zip`), and displays detected `.papihost/forms/*.json` badges in the ZIP inspection panel for all ZIP sources. |
| **5** | Implemented | Form Builder "Starter Sites" Integration & End-to-End Sign-Off | `components/forms/FormBuilderStudio.tsx`, `app/forms-builder/page.tsx` | Form Builder includes a **Starter Sites** tab/drawer to browse, customize, download any 4-site sample `.zip`, or load a sample’s form spec directly into the visual editor for deeper edits; full tests, ESLint, and production build green. |

---

## Sprint Breakdown & Security Invariants

### Sprint 1 — First-Class `.papihost/forms/` Inspection & Nested Docroot Discovery
- **PHP (`DomainZipService::inspectZipFolders`)**:
  - Recognize `.papihost/`, `.papihost/forms/`, and `.papihost/forms/<slug>.json` (at archive root, inside a wrapper folder, or inside any nested `zip_docroot`) as PapiHost Form metadata instead of counting them in `skipped_dotfiles`.
  - Continue enforcing strict Zip Slip, POSIX symlink, duplicate path, and `<= 128 KB` size limits; any unexpected or executable file inside `.papihost/` (e.g., `.papihost/evil.php`, `.papihost/secret.env`) is still skipped and flagged.
  - Return `detected_forms` (`Array<{ id, path, docroot, valid, title?, actions?, errors? }>`) and `detected_forms_count`.
- **PHP (`FormManager` + `FormRuntimeHandler`)**:
  - Extend `resolveForm()`, `discoverZipFormIds()`, `readFormFromZip()`, and `inspectZipForms()` with optional `string $zipDocroot = ''`.
  - Prioritize `<zipDocroot>/.papihost/forms/<id>.json` when `zip_docroot` is non-empty, falling back cleanly to archive-root / 1-level wrapper `.papihost/forms/<id>.json`.
  - Pass `$domainConfig['zip_docroot']` from `FormRuntimeHandler::prepareResponse()` and `$domain->zipDocroot` from `FormManager::listDomainForms()` / `getDomainForm()` / `syncDomainForms()`.
- **TypeScript (`lib/domainValidation.ts` + `components/papihost/types.ts`)**:
  - Mirror `.papihost/forms/<slug>.json` recognition inside `buildZipFolderTree()` returning `detected_forms` and `detected_forms_count`.

### Sprint 2 — Source-Controlled Starter Sample Catalog (`lib/sampleSites.ts`)
- Curated 4-site pack, zero external CDN dependencies, `< 100 KB` uncompressed each:
  1. **`saas-waitlist`** — Single-page product launch with dark editorial aesthetic, pricing highlights, and conditional `waitlist` form (`visible_when` team size/company field, AJAX JSON mode, `save_db`).
  2. **`agency-portfolio`** — Multi-page studio website (`/index.html`, `/services/index.html`, `/contact/index.html`) demonstrating clean directory URLs + `two_column` `contact` inquiry form (`inherit` theme, conditional project budget field).
  3. **`event-rsvp`** — Workshop/conference landing page + `/thanks/index.html` demonstrating `radio`, `select`, `number`, `date`, `checkbox` fields and `response.mode = "redirect"` (`success_redirect: "/thanks/"`).
  4. **`support-hub`** — Customer help center bundling **two forms** (`bug-report.json` + `feature-request.json`) in a single archive to showcase multi-form discovery and per-form submission filtering.
- Safe customization helper (`sanitizeSampleCustomization`):
  - Bounds `siteName` (`<= 80` chars) and `tagline` (`<= 180` chars), strips control chars, HTML-escapes every interpolated string, validates `accentColor` strictly as `#RRGGBB`, and validates `emailAlias` against `^[a-z0-9][a-z0-9_-]{0,63}$`.
  - Only appends a `send_email` action when explicitly enabled with a valid alias; `save_db` is always included so every published sample stores submissions immediately on any PHP server.

### Sprint 3 — Download API Route & Automated Tests
- `GET /api/samples/[id]/zip` validates `id` against the allowlist (`404` for unknown IDs), sanitizes optional query params, builds the deterministic ZIP buffer with `JSZip`, validates all embedded forms, and serves `application/zip` with `X-Content-Type-Options: nosniff` and `Cache-Control: no-store`.
- `lib/sampleSites.test.ts` verifies all 4 samples generate valid ZIPs, every `.papihost/forms/*.json` passes `validateFormSpec()`, customization inputs are safely escaped against HTML/CSS injection, and `buildZipFolderTree()` reports `detected_forms` with zero dotfile warnings.
- `php-src/tests/domain_forms_test.php` adds regression checks for `DomainZipService` `detected_forms` (including rejecting `.papihost/evil.php`) and `FormManager` nested `<zip_docroot>/.papihost/forms/` resolution.

### Sprint 4 & 5 — Console `DomainZipPicker` & Form Builder Integration
- Reusable `components/forms/SampleSiteGallery.tsx` supporting:
  - Card grid with form badges, page structure summary, and feature tags.
  - Inline customization bar (Site Name, Tagline, Accent Color swatches + hex picker, optional Email Notification toggle bound to live `domains.forms.capabilities` aliases).
  - Direct **"Stage & Inspect ZIP"** action in `DomainZipPicker` (feeds straight into `handleLocalFile` chunked staging & server inspection — no download/re-upload loop), plus **"Download `.zip`"** and **"Edit Form in Builder"** actions.
- `DomainZipPicker` also displays a green **Detected PapiHost Forms** panel whenever any uploaded, GitHub, remote URL, or sample ZIP contains `.papihost/forms/*.json`.
- `FormBuilderStudio` adds a **Starter Sites** tab so visitors on `/forms-builder` or inside Console → Forms can customize & download any starter site ZIP or load any sample’s form directly into the visual editor.
