# Shared-Hosting MariaDB Registry, Site & Workspace Access Governance, Best Practices & Use Cases

Comprehensive reference for registering multiple shared-hosting **MariaDB** databases in **PapiHost**, governing which **sites (domains/plugins)** and **member workspaces** can query or write to each database, and designing resilient PHP 8.1+ shared-hosting architectures.

Interactive Admin UI: **Console -> Database & Logs -> MariaDB Databases / Site & Workspace Access / Best Practices & Use Cases**  
Interactive Reference View: **`/scaling-docs` -> MariaDB Guide**

---

## 1. Architecture Overview

Shared hosting plans (IONOS, cPanel, OVHcloud, Hostinger, o2switch, Plesk) commonly allow provisioning **10 to 100+ MariaDB databases** alongside PHP 8.1+. Rather than embedding plaintext database passwords inside individual site ZIPs or giving every site and AI workspace the same credentials, PapiHost centralizes MariaDB credentials and enforces least-privilege access per consumer:

1. **Control Plane Encrypted Vault (`DATA_DIR/mariadb.json`)**
   - Passwords are encrypted at rest with **AES-256-GCM** via `lib/server/mariadbStore.ts` (`encryptSecret` / `decryptSecret`).
   - API responses (`/api/mariadb*`) return only masked password previews (`passwordPreview`) and require an authenticated admin Bearer session (`withAdminRoute`).
   - The Next.js Control Plane never opens raw outbound TCP connections to arbitrary database hosts. When a PHP host is connected, **Sync & Test** (`/api/mariadb/[id]/sync`) pushes credentials and grants over HMAC-SHA256 signed HTTPS to the SSRF-validated PHP agent, which executes the live `PDO` connection check locally on the shared host.
   - **Quick Fill Snippet Importer**: In the admin form (**Console → Database & Logs → MariaDB Databases**), paste a full IONOS PHP `define('DB_NAME', ...)` block (French or English), PHP variables (`$host_name`, `$database`, ...), `.env` lines, `mysql://` URL, or PDO DSN to auto-fill all fields locally in the browser; placeholder passwords like `<Veuillez saisir ici votre mot de passe.>` are automatically skipped.
   - Exportable `config.php` snippets always reference `getenv('MARIADB_PASS_<ALIAS>')` so raw passwords are never written to static config templates.

2. **PHP Agent Multi-Database Registry (`php-src/src/MariaDbManager.php`)**
   - Stores synced database profiles and access grants in `storage/data/mariadb.sqlite` (strictly outside `public/`, file mode `0640`), with passwords encrypted via OpenSSL **AES-256-GCM** keyed from `hmac_secret:api_key`.
   - Merges static `'mariadb'` profiles/grants from `config/config.php` seamlessly with runtime SQLite entries.
   - Enforces native prepared statements (`PDO::ATTR_EMULATE_PREPARES => false`), `utf8mb4` charset, connection timeouts, anti-stacking SQL guards, `allow_writes`, `permission` (`read_only` vs `read_write`), `allow_ddl`, and per-query `max_rows` caps (`1–50,000` rows per JSON API/MCP response, default `1,000`).

3. **Two Isolated Consumer Paths**
   - **Sites / Domain Plugins (`PluginContext::getMariaDb()`)**: Plugins declare `'storage_mariadb'` in `plugin.json` capabilities. At runtime, `$ctx->getMariaDb('shop_prod')` verifies that the currently served domain has an active grant for `'shop_prod'` and returns a ready-to-use `\PDO` handle without exposing the underlying password. Native PDO plugins are not capped by `max_rows` and can store or stream millions of rows normally.
   - **Member Workspaces & AI Agents (`workspace.mariadb.*`)**: Scoped member tokens can list only their granted aliases (`papihost_workspace_mariadb_list`) and run parameterized SQL (`papihost_workspace_mariadb_query`) subject to `read_only`, `allow_ddl`, and per-query `max_rows` (up to `50,000` rows per request; use keyset `WHERE id > ? LIMIT ...` pagination for larger datasets).

---

## 2. Shared-Hosting Provider Setup Notes

| Provider | Typical Hostname | Port / Socket | Connection & Quota Notes | Recommended TLS |
| :--- | :--- | :--- | :--- | :--- |
| **IONOS Shared Hosting** | `db5000000000.hosting-data.io` | `3306` | ~30–60 `max_user_connections`, 2 GB per database | `preferred` |
| **cPanel (Namecheap / A2 / SiteGround)** | `localhost` | `3306` / local socket | ~25–50 `max_user_connections`; use `localhost` for lowest latency | `disabled` (loopback) |
| **OVHcloud Web Hosting** | `account.mysql.db` | `3306` | ~30 concurrent connections; 400 MB–1 GB on Pro plans | `preferred` |
| **Hostinger hPanel** | `localhost` | `3306` | ~25–50 `max_user_connections`; up to 3 GB per database | `disabled` (loopback) |
| **o2switch** | `localhost` | `3306` / local socket | Generous storage; index queries to stay inside per-account CPU threads | `disabled` (loopback) |
| **Plesk Shared Hosting** | `localhost` or remote host | `3306` | Create one Plesk DB user scoped strictly to one schema | `preferred` |
| **Managed / Remote MariaDB** | Custom FQDN | `3306` | Always enforce TLS when traversing non-loopback networks | `required` |

---

## 3. SQLite vs MariaDB on Shared Hosting

PapiHost supports both **per-domain/workspace SQLite** and **multi-database MariaDB**. Use the right engine for each workload:

| Dimension | SQLite (Per-Domain / Workspace) | MariaDB (Shared Host InnoDB) | Guidance |
| :--- | :--- | :--- | :--- |
| **Concurrent Writers** | Single writer lock at a time (NFS-safe `DELETE` journal mode on IONOS) | Row-level InnoDB locking for dozens of concurrent writers | Stay on SQLite for read-heavy sites & personal workspaces; move to MariaDB when multiple visitors write concurrently. |
| **Dataset Scale** | Ideal for `< 100 MB` per domain or member workspace | Scales cleanly from `500 MB` to `10 GB+` with InnoDB buffer pool & composite indexes | Choose MariaDB for catalogs `> 5,000` rows, order ledgers, or multi-year analytics. |
| **Cross-Site Sharing** | Isolated single file per domain or member workspace | One database safely shared across multiple sites & workspaces via PapiHost access grants | Ideal for a central product/content hub written by 1 admin site and read by N regional storefronts. |
| **Transactions & Integrity** | ACID per file; higher contention under checkout spikes | Full ACID with `SELECT ... FOR UPDATE`, foreign keys, and strict SQL modes | Mandatory for inventory reservations, ticket bookings, and Stripe webhook ledgers. |
| **Shared Hosting Overhead** | Zero setup, 1 inode per DB, trivial ZIP backup | Requires hosting panel creation & credential registry; 0 filesystem inodes per row | Register credentials once in PapiHost and grant per site/workspace without scattering passwords. |

---

## 4. Best Practices & Security Guardrails

1. **Isolate Databases by Blast Radius (One DB + User per Production App)**
   - Prefer one dedicated MariaDB database and scoped DB user per production site. If your hosting plan caps total database count (e.g., 1–5 DBs), configure a mandatory `table_prefix` on every site grant in PapiHost so tables never collide.
2. **Default Site & Workspace Grants to `read_only` and Keep `allow_ddl` Off**
   - Public storefront sites, search indexes, and BI/AI workspaces rarely need write access. Reserve `read_write` for the primary transactional site and enable `allow_ddl` only during deliberate schema migrations.
3. **Enforce `utf8mb4`, Native Prepared Statements & InnoDB**
   - Always use `charset=utf8mb4` (full 4-byte Unicode/emoji support), `PDO::ATTR_EMULATE_PREPARES => false`, and InnoDB tables. `MariaDbManager` sets these automatically.
4. **Respect Shared-Hosting Connection Ceilings (No Persistent PDO)**
   - Never enable `PDO::ATTR_PERSISTENT` on shared Apache/PHP-FPM workers—idle workers quickly exhaust 25–60 `max_user_connections`. Pair MariaDB with PapiHost **Tier-1 `PublicPageCache`** so 95%+ of anonymous requests never touch PHP or MariaDB.
5. **Keep Credentials Strictly Outside `public/` and Site ZIPs**
   - Never embed DB passwords in `site.zip`, client JS, or Git repositories. Store them in PapiHost's encrypted registry or server environment variables (`getenv()`).
6. **Automate Nightly Logical Backups & Index Every Filter/Join Column**
   - Add composite indexes matching `WHERE` + `ORDER BY` clauses, inspect queries with `EXPLAIN` in the SQL Explorer, and schedule nightly compressed SQL dumps via `bin/cron.php` outside `public/`.

---

## 5. Popular MariaDB Use Cases & Real-World Projects

| # | Use Case / Project | Why MariaDB Wins | Recommended Site & Workspace Grant Pattern | Core Tables |
| :- | :--- | :--- | :--- | :--- |
| 1 | **Headless E-Commerce Storefront & Order Ledger** | Atomic InnoDB `SELECT ... FOR UPDATE` stock reservations + concurrent Stripe webhooks without SQLite lock timeouts | Checkout domain: `read_write` (`allow_ddl: false`); regional catalogs & finance workspace: `read_only` | `products`, `skus`, `inventory_locks`, `orders`, `order_items`, `webhook_events` |
| 2 | **Appointment Booking, Events & Seat Ticketing** | Composite unique constraints `(resource_id, slot_start)` prevent double-booking during live ticket drops | Booking site: `read_write`; ops workspace: `read_only` | `resources`, `availability_slots`, `bookings`, `waitlist_entries`, `notifications` |
| 3 | **LMS, AI Training Cohorts & Certification Portal** | Concurrent quiz submissions & lesson progress across cohorts (`formations.ai.studio`) | Course site: `read_write`; instructor workspace: `read_write`; certificate verifier site: `read_only` | `courses`, `modules`, `enrollments`, `lesson_progress`, `quiz_attempts`, `certificates` |
| 4 | **Multi-Tenant B2B SaaS & Client Portal** | Normalized `tenant_id` foreign keys, RBAC memberships, usage metering & cross-tenant dashboards (`fraise.ai.studio`) | SaaS domain: `read_write`; support/ops workspaces: `read_only` (`max_rows: 1000`) | `tenants`, `users`, `memberships`, `projects`, `usage_events`, `audit_trail` |
| 5 | **Programmatic SEO Directory, Job Board & 1,000+ Page Catalog** | Eliminates 50 MB / 5,000-file ZIP caps & inode limits; InnoDB `FULLTEXT` search + Tier-1 Apache cache | Editorial CMS workspace: `read_write`; public directory site: `read_only` | `listings`, `categories`, `locations`, `listing_tags`, `editorial_revisions` |
| 6 | **Central Product / Content Hub Across Multiple Brand Sites** | Single source of truth updated once and consumed live by N localized domains | Studio admin site: `read_write`; satellite brand sites: `read_only` | `catalog_items`, `translations`, `price_tiers`, `site_visibility`, `releases` |
| 7 | **Cross-Domain Lead Capture Warehouse & Analytics Workspace** | Unifies leads & tickets from 10+ landing pages for analyst & AI-agent SQL reporting | Ingestion pipeline: `read_write`; analyst/AI workspaces: `read_only` (`max_rows: 5000`) | `leads`, `lead_sources`, `accounts`, `support_tickets`, `ticket_events` |
| 8 | **Community Forum, Q&A & Moderated Reviews** | High-concurrency replies, upvotes, moderation queues & full-text search | Community site & moderator workspace: `read_write`; marketing site: `read_only` | `threads`, `posts`, `votes`, `moderation_queue`, `member_profiles` |

---

## 6. Plugin & MCP Usage Examples

### Site Plugin (`storage_mariadb` capability)

Declare `'storage_mariadb'` in `plugin.json`:

```json
{
  "capabilities": ["site_app", "http_routes", "storage_mariadb"]
}
```

Then request a granted MariaDB handle inside `plugin.php`:

```php
$pdo = $ctx->getMariaDb('shop_prod');
$grant = $ctx->getMariaDbGrant('shop_prod');
$prefix = $grant['table_prefix'] ?? '';

$stmt = $pdo->prepare("SELECT id, sku, price_cents FROM {$prefix}products WHERE active = ? LIMIT 25");
$stmt->execute([1]);
$products = $stmt->fetchAll();
```

### Native PHP MCP Tools (`/mcp`)

- **Root Admin (`root_admin`)**:
  - `papihost_mariadb_capabilities`, `papihost_mariadb_list`, `papihost_mariadb_upsert`, `papihost_mariadb_delete`, `papihost_mariadb_test`
  - `papihost_mariadb_grants_list`, `papihost_mariadb_grants_set`, `papihost_mariadb_grants_revoke`
  - `papihost_mariadb_tables`, `papihost_mariadb_describe`, `papihost_mariadb_query`
- **Member Workspace (`member`)**:
  - `papihost_workspace_mariadb_list` — list MariaDB aliases granted to the authenticated member workspace.
  - `papihost_workspace_mariadb_query` — run parameterized SQL against a granted alias subject to `read_only`, `allow_ddl`, and `max_rows`.
