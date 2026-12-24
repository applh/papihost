# PapiHost Domain Forms (`zip_site`, `proxy` & `single_html`)

Standard JSON-driven form handling for domains hosted on PapiHost (`php-src`). Sites authored as **ZIP archives** (`mode = 'zip_site'`) or **reverse-proxied origins** (`mode = 'proxy'`) define both their frontend fields and backend processing instructions in a single validated JSON schema, while PapiHost handles public rendering, anti-spam protection, server-side validation, SQLite submission storage, outbound email, and SSRF-safe webhooks in PHP.

## Key Capabilities

- **One JSON Standard (`schema_version: "1.0"`)**: Split strictly into `public` (UI fields, labels, client/server validation, conditional `visible_when` rules) and `private` (rate limits, anti-spam, alias-only backend actions, response behavior).
- **Zero-Exposure Privacy**:
  - In `zip_site` archives, place form definitions at `.papihost/forms/<form_id>.json`. PapiHost's dot-directory security filter (`SafePath::normalizePublicUri()`) automatically blocks public HTTP access even when `zip_docroot` is the archive root.
  - In `proxy` source sites, PapiHost syncs `/.papihost/forms/<form_id>.json` through `ProxySecurityGuard` (or lets Root Admins attach/override the JSON directly in PapiHost storage so `private` rules never have to sit on a public origin).
  - Public visitors only ever receive the stripped `public` projection via `GET /_forms/<form_id>.json`.
- **Zero-Rewriting Public Rendering + `0 ms` Cache Compatibility**:
  - Source pages embed `<papihost-form id="contact"></papihost-form>` + `<script defer src="/_forms/runtime.js"></script>`.
  - Works identically across static HTML, React/Vue/Next SPAs (`zip_spa_fallback = 1`), and proxied sites with zero HTML rewriting in PHP 8.1+.
  - Warm pages stay cached at `0 ms` in Apache (`public/cache/public/<host>/`); `POST /_forms/<form_id>/submit` and `GET /_forms/token` bypass the static cache automatically.
- **Per-Domain Isolation**: Submissions are persisted lazily in `storage/domains/<host>/forms.sqlite` (IONOS NFS-safe `DELETE` journal mode).
- **Visual Form Builder Webapp**:
  - Available in Next.js at `/forms-builder` and inside the Console under **Forms**.
  - Mountable directly on the main PHP host at `/forms-builder` (on `management_hosts`) with zero Node.js dependency.
- **AI-Native MCP Tooling**: 9 native PHP `/mcp` tools (`papihost_forms_*`) plus the `build-domain-form` prompt let AI agents discover configured aliases, generate and validate form JSONs, attach or sync them to any hosted domain, and inspect submissions.

## Quick Start

1. **Create a Form JSON** using the Form Builder (`/forms-builder`), the PapiHost Console (**Forms** tab), or an AI agent connected to `/mcp`.
2. **Attach the Form** using any of three supported methods:
   - **ZIP Site**: Include `.papihost/forms/contact.json` inside your site archive and publish via **Domains → ZIP Site**.
   - **Proxy Site**: Host `/.papihost/forms/contact.json` on your origin and run **Sync Forms** (`domains.forms.sync`), or upload/attach the JSON directly as a PapiHost domain override (`domains.forms.upsert`).
   - **Direct API / MCP**: Call `domains.forms.upsert` or `papihost_forms_upsert`.
3. **Embed on Any Page**:
   ```html
   <papihost-form id="contact"></papihost-form>
   <script defer src="/_forms/runtime.js"></script>
   ```
4. **Configure Aliases on Your PHP Host** (`php-src/config/config.php`):
   ```php
   'forms' => [
       'enabled' => true,
       'email_aliases' => [
           'support' => 'support@yourdomain.com',
           'sales' => 'sales@yourdomain.com',
       ],
       'webhook_aliases' => [
           'crm_leads' => [
               'url' => 'https://hooks.example.com/leads',
               'headers' => ['Authorization' => 'Bearer YOUR_SECRET'],
           ],
       ],
   ],
   ```

## Documentation Index

- [`ARCHITECTURE.md`](./ARCHITECTURE.md) — End-to-end architecture, security matrix, runtime endpoints, storage layout, and MCP contract.
- [`AGILE_IMPLEMENTATION_PLAN.md`](./AGILE_IMPLEMENTATION_PLAN.md) — Sprint-by-sprint agile delivery roadmap and acceptance criteria.
- [`SCHEMA_V1.json`](./SCHEMA_V1.json) — Formal JSON Schema (`draft-2020-12`) shared by the Form Builder, PHP validator, and MCP agents.
