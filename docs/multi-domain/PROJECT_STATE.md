# Project State Tracker (`PapiHost` Multi-Domain Management)

> **Status**: **Implemented** — Sprints 1–6 completed across PHP agent, Next.js Console, tests, and IONOS documentation.

## Confirmed Architectural Decisions (All Recommendations Accepted)

- **Q1 — Management Surface**: Option A — PHP Signed REST API (`/api/domains.*`) + Root-Admin MCP Tools (`/mcp`) + Next.js Console `DomainsPanel`.
- **Q2 — Proxy Scope**: Option A — Read-only `GET`/`HEAD` pass-through + optional `PublicPageCache`.
- **Q3 — Management-Plane Isolation**: Option A — Restrict `/api`, `/mcp`, `/workspace` to explicit `management_hosts` (backward-compatible when empty).
- **Q4 — Persistence**: Option A — SQLite (`storage/data/domains.sqlite`, `PRAGMA journal_mode = DELETE`, `busy_timeout = 5000`) + atomic OPcache `DomainRegistry` compile (`config/domains.cache.php`) + atomic disk HTML outside `public/` (`storage/domains/<host>/index.html`).
- **Q5 — Canonical Redirects**: Option A — `301` alias redirect to primary host by default (configurable per domain via `canonical_redirect`).
- **Q6 — Proxy Rewriting**: Option A — Rewrite upstream `Location` redirects only; keep HTML body untouched.
- **Q7 — Docs Pack**: Option A — Created `docs/multi-domain/` mirroring `docs/php-cache/` and executed Sprints 1–6.

## Sprint Progress Log

- [x] **Sprint 1**: Dynamic Domain Store, Validation & OPcache Compilation (`DomainRecord`, `DomainStore`, `DomainManager`, extended `DomainRegistry`)
- [x] **Sprint 2**: Single-HTML Storage, Serving & Public Cache Integration (`SingleHtmlHandler`, atomic disk writes outside `public/`)
- [x] **Sprint 3**: Hardened PHP cURL Reverse Proxy (`ProxySecurityGuard`, `ReverseProxyHandler`, IP pinning, redirect rewrite, `probeUpstream`)
- [x] **Sprint 4**: Root Admin REST API, `ROOT_ADMIN_ONLY_TOOLS` MCP (`8` tools), `management_hosts` Gate & Host-Aware `SeoControl`
- [x] **Sprint 5**: Next.js Console `DomainsPanel`, `phpClient.ts` allowlist & `lib/domainValidation.ts` + `lib/domainValidation.test.ts`
- [x] **Sprint 6**: `php-src/tests/multi_domain_test.php`, `IONOS_DEPLOYMENT.md`, `AI_STUDIO_PLAYBOOK.md` (with mandatory Solutions/Pros/Cons/Recommendation questioning protocol) & end-to-end verification

## Key Artifacts & File Inventory

### Documentation (`docs/multi-domain/`)
- `README.md` — Multi-domain pack overview & quick start
- `AI_STUDIO_PLAYBOOK.md` — Google AI Studio workflow + mandatory Solutions/Pros/Cons/Recommendation Agent Questioning Protocol
- `ARCHITECTURE.md` — Shared DocumentRoot request pipeline, SQLite + OPcache persistence, security model
- `AGILE_IMPLEMENTATION_PLAN.md` — Sprint 1–6 prompts optimized for Google AI Studio conversations
- `IONOS_DEPLOYMENT.md` — IONOS Domain Center, SSL, `.htaccess`, OPcache, and `management_hosts` runbook
- `PROJECT_STATE.md` — This state tracker

### PHP Agent (`php-src/`)
- `src/Domains/DomainRecord.php` — Immutable DTO & registry serializer
- `src/Domains/DomainStore.php` — Parameterized SQLite PDO store (`DELETE` journal mode)
- `src/Domains/DomainManager.php` — Validation, alias collision checks, atomic HTML writes, OPcache compile & cache purge
- `src/Domains/SingleHtmlHandler.php` — Serves `/` and `/index.html`, ETag/304, `X-Robots-Tag`, `PublicPageCache` integration
- `src/Domains/ProxySecurityGuard.php` — Scheme/port/credential checks, DNS resolution IP filter, self-host & proxy-loop guard
- `src/Domains/ReverseProxyHandler.php` — Read-only `GET`/`HEAD` cURL proxy with IP pinning, byte cap, header scrubbing, `Location` rewrite, `probeUpstream()`
- `src/Cache/DomainRegistry.php` — Backward-compatible OPcache registry carrying mode, aliases, canonical redirect, and proxy fields
- `src/FrontController.php` — `management_hosts` gate, canonical alias `301` redirect, `single_html` and `proxy` dispatch
- `src/SeoControl.php` — Host-aware `robots.txt` and `sitemap.xml` generation
- `src/Application.php` — 8 `domains.*` Root Admin API actions
- `src/McpServer.php` — 8 `papihost_domains_*` tools restricted to `ROOT_ADMIN_ONLY_TOOLS`
- `config/config.example.php` — Added `management_hosts` and `domains_manager` configuration
- `tests/multi_domain_test.php` — Standalone PHP 8.1+ verification script (run with `php php-src/tests/multi_domain_test.php` on PHP 8.1+/IONOS)

### Next.js Control Plane
- `lib/domainValidation.ts` — Pure hostname, alias, proxy URL, byte-size, form validation, and list filtering helpers
- `lib/domainValidation.test.ts` — `node:test` unit tests for `lib/domainValidation.ts`
- `lib/server/phpClient.ts` — Allowlisted all 8 `domains.*` actions (4 write actions gated against read-only hosts)
- `components/papihost/types.ts` — Added `'domains'` nav section & `ManagedDomainRecord` / `ManagedDomainsSummary` / `ProxyProbeResult`
- `components/papihost/DomainsPanel.tsx` — Multi-domain management table, Single HTML editor with sandboxed preview & upload, Site Proxy editor with upstream tester, and IONOS checklist
- `components/papihost/PapiHostApp.tsx` — Added `Domains` sidebar route and header title
