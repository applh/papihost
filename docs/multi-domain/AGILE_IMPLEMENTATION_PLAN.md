# Agile Implementation Plan — Multi-Domain Management (6 Sprints)

Each sprint maps to **one focused Google AI Studio conversation**, produces working code integrated with `php-src` (`PapiHost`) and/or the Next.js Console, includes verification tests, and enforces the **Solutions / Pros / Cons / Recommendation** Agent Questioning Protocol from [`AI_STUDIO_PLAYBOOK.md`](./AI_STUDIO_PLAYBOOK.md).

---

## Sprint Roadmap Overview

| Sprint | Focus | Key Deliverables | AI Studio Mode |
| :--- | :--- | :--- | :--- |
| **1** | Dynamic Domain Store & OPcache Registry | `DomainRecord`, `DomainStore`, `DomainManager`, `DomainRegistry` mode extension | Build / Code Mode |
| **2** | Single-HTML Mode & Public Cache | `SingleHtmlHandler`, atomic HTML storage, canonical `301` redirect, `PublicPageCache` warm/purge | Build / Code Mode |
| **3** | Hardened PHP cURL Reverse Proxy | `ProxySecurityGuard`, `ReverseProxyHandler`, `FrontController` proxy wiring | Security Build Mode |
| **4** | Root Admin API, MCP Tools & Host Isolation | `Application` actions, `McpServer` root-admin tools, `management_hosts` gate, host-aware `SeoControl` | Build / Code Mode |
| **5** | Root Admin Domains Console UI | `lib/domainValidation.ts` + unit tests, `DomainsPanel`, `PapiHostApp` nav, `phpClient` allowlist | Build / Code Mode |
| **6** | Security Audit, E2E Suite & IONOS Runbook | `php-src/tests/multi_domain_test.php`, `IONOS_DEPLOYMENT.md`, final `PROJECT_STATE.md` | Review & Audit Mode |

---

## Sprint 1 — Dynamic Domain Store, Validation & OPcache Compilation

- **User Story**: As a Root Admin, I want an IONOS-safe SQLite domain store that validates hostnames, aliases, and mode configs and compiles them atomically into `config/domains.cache.php`.
- **Deliverables**: `php-src/src/Domains/DomainRecord.php`, `DomainStore.php`, `DomainManager.php`, and backward-compatible mode metadata support in `Cache/DomainRegistry.php`.
- **Conversation 1 Prompt**:
  ```text
  [System Instructions: Paste AGENT QUESTIONING PROTOCOL from docs/multi-domain/AI_STUDIO_PLAYBOOK.md]
  [Attach: docs/multi-domain/ARCHITECTURE.md, docs/multi-domain/PROJECT_STATE.md, php-src/src/Cache/DomainRegistry.php, SafePath.php]

  Execute Sprint 1: build DomainRecord, SQLite DomainStore (PRAGMA journal_mode=DELETE, busy_timeout=5000), DomainManager (host/alias validation, collision checks, OPcache DomainRegistry rebuild), and backward-compatible DomainRegistry extensions for single_html and proxy modes.
  Rule: Any open decision must present 2–3 solutions with Pros, Cons, and a clear Recommendation.
  ```

## Sprint 2 — Single-HTML Domain Storage, Serving & Public Cache Integration

- **User Story**: As a Root Admin, I want to publish a single HTML file for any domain with ETag/`304`, canonical `301` alias redirects, and automatic Tier-1 Apache cache warming and purging.
- **Deliverables**: Atomic HTML read/write/delete in `DomainManager`, `php-src/src/Domains/SingleHtmlHandler.php`, `FrontController` canonical redirect & `single_html` dispatch.
- **Conversation 2 Prompt**:
  ```text
  [System Instructions: Paste AGENT QUESTIONING PROTOCOL]
  [Attach: ARCHITECTURE.md, PROJECT_STATE.md, FrontController.php, PublicPageCache.php, DomainManager.php]

  Execute Sprint 2: add atomic Single-HTML storage outside public/ (2 MB default cap, SHA-256 tracking, instant PublicPageCache purge on primary + aliases), SingleHtmlHandler (ETag/304, X-Robots-Tag, cache warm-up), and FrontController canonical 301 + single_html routing.
  Rule: Any open decision must present 2–3 solutions with Pros, Cons, and a clear Recommendation.
  ```

## Sprint 3 — Hardened PHP cURL Reverse Proxy (`proxy` Mode)

- **User Story**: As a Root Admin, I want to proxy an external website cleanly over PHP cURL with strict outbound IP filtering, loop prevention, timeouts, and optional caching.
- **Deliverables**: `php-src/src/Domains/ProxySecurityGuard.php`, `php-src/src/Domains/ReverseProxyHandler.php`, `FrontController` `proxy` dispatch.
- **Conversation 3 Prompt**:
  ```text
  [System Instructions: Paste AGENT QUESTIONING PROTOCOL]
  [Attach: ARCHITECTURE.md, PROJECT_STATE.md, FrontController.php, PublicPageCache.php]

  Execute Sprint 3: implement ProxySecurityGuard (http/https only, DNS resolution blocking loopback/private/link-local/metadata IPv4 & IPv6, self-host & Via loop checks) and ReverseProxyHandler (CURLOPT_RESOLVE IP pinning, manual redirect validation, GET/HEAD read-only, streaming max-byte cap, hop-by-hop header stripping, Location rewrite, optional PublicPageCache, and probeUpstream()). Wire mode='proxy' in FrontController.
  Rule: Any open decision must present 2–3 solutions with Pros, Cons, and a clear Recommendation.
  ```

## Sprint 4 — Root Admin REST API, Scoped MCP Tools & Management-Plane Isolation

- **User Story**: As a Root Admin, I want REST API and MCP tools strictly gated to `root_admin`, while keeping `/api`, `/mcp`, and `/workspace` inaccessible on non-management domains.
- **Deliverables**: `Application.php` `domains.*` actions, `McpServer.php` `ROOT_ADMIN_ONLY_TOOLS` (`papihost_domains_*`), `FrontController.php` `management_hosts` gate, host-aware `SeoControl.php`, `config/config.example.php` updates.
- **Conversation 4 Prompt**:
  ```text
  [System Instructions: Paste AGENT QUESTIONING PROTOCOL]
  [Attach: ARCHITECTURE.md, PROJECT_STATE.md, Application.php, McpServer.php, FrontController.php, SeoControl.php, config.example.php]

  Execute Sprint 4: wire domains.* REST actions, root_admin-only papihost_domains_* MCP tools, management_hosts isolation in FrontController, and host-aware SeoControl.
  Rule: Any open decision must present 2–3 solutions with Pros, Cons, and a clear Recommendation.
  ```

## Sprint 5 — Root Admin Domains Console UI

- **User Story**: As a Root Admin, I want a `Domains` panel in the Next.js Console to add/edit Single HTML and Site Proxy domains, test upstream origins, and purge caches in one click.
- **Deliverables**: `lib/domainValidation.ts` + `lib/domainValidation.test.ts`, `lib/server/phpClient.ts` action allowlist, `components/papihost/DomainsPanel.tsx`, `PapiHostApp.tsx` sidebar integration.
- **Conversation 5 Prompt**:
  ```text
  [System Instructions: Paste AGENT QUESTIONING PROTOCOL]
  [Attach: ARCHITECTURE.md, PROJECT_STATE.md, PapiHostApp.tsx, types.ts, lib/server/phpClient.ts]

  Execute Sprint 5: add DomainsPanel with Single HTML editor/upload, Site Proxy config + Test Upstream probe, search/mode filters, and cache purge wired to /api/hosts/[id]/proxy. Add unit tests for validation helpers and verify build & lint.
  Rule: Any open decision must present 2–3 solutions with Pros, Cons, and a clear Recommendation.
  ```

## Sprint 6 — Security Audit, End-to-End Verification & IONOS Runbook

- **User Story**: As a Root Admin deploying to IONOS, I want an automated PHP CLI test suite covering all security invariants and a step-by-step IONOS DNS/SSL runbook.
- **Deliverables**: `php-src/tests/multi_domain_test.php`, `docs/multi-domain/IONOS_DEPLOYMENT.md`, final `docs/multi-domain/PROJECT_STATE.md`.
- **Conversation 6 Prompt**:
  ```text
  [System Instructions: Paste AGENT QUESTIONING PROTOCOL]
  [Attach: ARCHITECTURE.md, PROJECT_STATE.md, all Sprint 1–4 PHP classes]

  Execute Sprint 6 (Review & Audit Mode): audit host-header safety, proxy IP/redirect/loop guards, RBAC, management-plane isolation, and cache isolation; write multi_domain_test.php and IONOS_DEPLOYMENT.md; mark PROJECT_STATE.md Production Ready.
  Rule: Any audit trade-off must present 2–3 solutions with Pros, Cons, and a clear Recommendation.
  ```
