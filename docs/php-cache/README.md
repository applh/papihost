# PapiHost PHP Cache Subsystem Documentation

Complete architecture, security specification, and agile Google AI Studio implementation plan for adding a two-tier caching layer to `php-src` (`PapiHost`) on **IONOS shared hosting**.

## Objectives

1. **Private Workspace ZIP Extraction Cache**
   - Lazily extract requested files from per-member `storage/workspaces/<member_id>/vfs/workspace.zip` archives (~100 MB+ scale) and cache them for fast repeat delivery.
   - Enforce strict per-user / member authorization on every request without leaking files to unauthorized users or shared proxies.
   - Protect IONOS shared hosting inode quotas (~262k files) using a **hybrid SQLite BLOB (`<= 64 KB`) + disk (`> 64 KB`)** cache store.

2. **Centralized Multi-Domain Front-Site Cache**
   - Keep `php-src/public/index.php` (`PapiHost\FrontController`) as the centralized multi-domain webapp router handling pages and assets across hosted domains.
   - Support both an optional **Apache `.htaccess` public cache bypass** (0 ms PHP overhead on public cache hits) and a **Stage-1 micro-router** inside `FrontController` backed by OPcache-compiled domain config arrays.

## Documentation Index

| Document | Purpose |
| :--- | :--- |
| [`ARCHITECTURE.md`](./ARCHITECTURE.md) | System design, `php-src` integration map, request lifecycles, SQLite schema, security hardening, and IONOS tuning |
| [`AGILE_IMPLEMENTATION_PLAN.md`](./AGILE_IMPLEMENTATION_PLAN.md) | 6-sprint agile roadmap with exact `PapiHost\` deliverables, acceptance criteria, prompts, and **Next Prompt & Mode** handoffs |
| [`AI_STUDIO_PLAYBOOK.md`](./AI_STUDIO_PLAYBOOK.md) | Operating manual for running each sprint across separate Google AI Studio conversations without context drift |
| [`PROJECT_STATE.md`](./PROJECT_STATE.md) | Living handoff log initialized with the current `php-src` baseline (update after every conversation) |

## Quick Start (Google AI Studio)

1. Open a new Google AI Studio conversation in **Build / Code Mode** (Thinking: Medium, Temperature: `0.2`).
2. Attach or paste [`ARCHITECTURE.md`](./ARCHITECTURE.md) and [`PROJECT_STATE.md`](./PROJECT_STATE.md).
3. Copy and send the **Sprint 1 Prompt** from [`AGILE_IMPLEMENTATION_PLAN.md`](./AGILE_IMPLEMENTATION_PLAN.md).
4. After each sprint, update [`PROJECT_STATE.md`](./PROJECT_STATE.md) and move to the **Next Prompt & Mode** specified at the end of that sprint.
