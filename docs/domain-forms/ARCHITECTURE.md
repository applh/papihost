# PapiHost Domain Forms — Technical Architecture

## 1. System Overview & Request Flow

PapiHost hosts multiple domains (`zip_site`, `proxy`, `single_html`) from a single IONOS-safe DocumentRoot (`php-src/public/`). Warm `GET`/`HEAD` requests are served directly by Apache at `0 ms` PHP overhead via `public/.htaccess`. Form interactions use a dedicated `/_forms/*` namespace on every hosted domain and `/forms-builder` on management hosts:

```text
Visitor Browser (https://launch.example.com/contact)
  │
  ├─ 1. GET /contact  ────────────────────────▶ [Apache Tier-1 Cache: 0 ms]
  │     HTML contains:                          Serves cached page with
  │     <papihost-form id="contact">            zero per-user CSRF tokens
  │     <script defer src="/_forms/runtime.js">
  │
  ├─ 2. GET /_forms/runtime.js  ──────────────▶ [FrontController -> FormRuntimeHandler]
  │     GET /_forms/contact.json                Returns stripped `public` JSON only
  │                                             (ETag + Cache-Control; `private` NEVER sent)
  │
  ├─ 3. GET /_forms/token?form=contact ───────▶ [FrontController -> FormRuntimeHandler]
  │     (fetched on focus/submit, no-store)     Returns stateless HMAC-SHA256 token
  │                                             bound to host + form_id + timestamp
  │
  └─ 4. POST /_forms/contact/submit ──────────▶ [FrontController -> FormRuntimeHandler]
        (always bypasses Apache GET cache)       1. Origin / Sec-Fetch-Site verification
                                                 2. Stateless HMAC token + min-delay + honeypot
                                                 3. Per-IP + per-form rate limit (forms.sqlite)
                                                 4. Authoritative schema + visible_when validation
                                                 5. Execute `private.actions` pipeline:
                                                    • save_db    -> storage/domains/<host>/forms.sqlite
                                                    • send_email -> MailService (alias-only recipient)
                                                    • webhook    -> ProxySecurityGuard + pinned cURL (alias-only)
                                                 6. Return JSON (AJAX) or safe relative redirect (PRG)
```

---

## 2. Locked Architectural Decisions

| # | Decision Area | Adopted Design | Rationale |
| :---: | :--- | :--- | :--- |
| **1** | **Form JSON Sourcing** | **Hybrid** (`storage/domains/<host>/forms/<id>.json` override → `site.zip` `.papihost/forms/<id>.json` → synced proxy cache) | Preserves Git/ZIP source-of-truth while allowing Root Admins to store private specs in PapiHost when proxy origins are public. |
| **2** | **Public Rendering** | **Light-DOM Web Component** (`<papihost-form id="...">` + `/_forms/runtime.js` + `/_forms/<id>.json`) | Zero HTML parsing/rewriting in PHP 8.1+; 100% compatible with React/Vue/Next SPAs (`zip_spa_fallback = 1`), `proxy`, and `zip_site`; inherits site typography/CSS cleanly via low-specificity `:where(.pf-*)` defaults. |
| **3** | **Form Builder Hosting** | **Dual-Mount** (Next.js `/forms-builder` + Console tab **and** zero-dependency PHP route `/forms-builder` on `management_hosts`) | Works with or without Node.js; exports `.papihost/forms/<id>.json`, embed snippets, and ZIP packages; pushes live via API when authenticated. |
| **4** | **MCP Agent Scope** | **Full Lifecycle (`/mcp`)** (`papihost_forms_schema`, `capabilities`, `validate`, `list`, `get`, `upsert`, `delete`, `sync`, `submissions`) + `build-domain-form` prompt | AI agents can inspect host aliases, generate validated JSON, attach/sync to live domains, and audit submissions end-to-end. |
| **5** | **Submission Storage** | **Per-Domain SQLite** (`storage/domains/<host>/forms.sqlite`, created lazily, `PRAGMA journal_mode = DELETE`, `busy_timeout = 5000`) | Strict tenant isolation, IONOS NFS safety, zero cross-domain lock contention, and clean domain export/delete lifecycle. |

---

## 3. Standard Form JSON Contract (`schema_version: "1.0"`)

Every form file is a UTF-8 JSON document (`<= 128 KB`) validated identically by `lib/formSchema.ts` (TypeScript) and `php-src/src/Forms/FormSchemaValidator.php` (PHP):

```json
{
  "schema_version": "1.0",
  "id": "contact",
  "public": {
    "title": "Contact Us",
    "description": "Tell us about your project and we will reply within one business day.",
    "submit_label": "Send Message",
    "ui": {
      "layout": "stacked",
      "theme": "inherit",
      "accent_color": "#2563eb"
    },
    "fields": [
      {
        "name": "full_name",
        "type": "text",
        "label": "Full Name",
        "placeholder": "Ada Lovelace",
        "required": true,
        "min_length": 2,
        "max_length": 120
      },
      {
        "name": "email",
        "type": "email",
        "label": "Work Email",
        "placeholder": "ada@example.com",
        "required": true,
        "max_length": 254
      },
      {
        "name": "topic",
        "type": "select",
        "label": "Inquiry Type",
        "required": true,
        "options": [
          { "value": "support", "label": "Technical Support" },
          { "value": "sales", "label": "Enterprise Sales" },
          { "value": "partnership", "label": "Partnership" }
        ]
      },
      {
        "name": "company",
        "type": "text",
        "label": "Company Name",
        "required": true,
        "max_length": 120,
        "visible_when": { "field": "topic", "op": "eq", "value": "sales" }
      },
      {
        "name": "message",
        "type": "textarea",
        "label": "Message",
        "required": true,
        "min_length": 10,
        "max_length": 2000,
        "rows": 4
      },
      {
        "name": "consent",
        "type": "checkbox",
        "label": "I agree to be contacted regarding this inquiry.",
        "required": true
      }
    ]
  },
  "private": {
    "rate_limit": {
      "max_requests": 5,
      "window_sec": 300
    },
    "anti_spam": {
      "honeypot": true,
      "require_token": true,
      "min_submit_sec": 2
    },
    "actions": [
      {
        "type": "save_db",
        "collection": "contact_inquiries"
      },
      {
        "type": "send_email",
        "to_alias": "support",
        "subject_template": "[{{host}}] New inquiry from {{full_name}}",
        "reply_to_field": "email"
      }
    ],
    "response": {
      "mode": "json",
      "success_message": "Thank you! Your message has been received.",
      "success_redirect": ""
    }
  }
}
```

### Supported Field Types (v1.0)
`text`, `email`, `textarea`, `number`, `tel`, `url`, `select`, `radio`, `checkbox`, `date`, `hidden`.

### Declarative Conditional Logic (`visible_when`)
Evaluated identically in JS (`runtime.js` & Form Builder) and PHP (`FormSchemaValidator`):
- Operators: `eq`, `neq`, `in`, `not_empty`, `empty`.
- When a field's `visible_when` predicate evaluates to `false`, the browser hides it and PHP **skips `required` enforcement** and excludes it from stored submission values.

### Supported Backend Actions (v1.0)
1. **`save_db`**: Persists validated submission JSON, client IP hash (privacy-preserving SHA-256 salted with HMAC secret), user-agent snippet, and action execution status into `storage/domains/<host>/forms.sqlite`.
2. **`send_email`**: Resolves `to_alias` strictly against `config['forms']['email_aliases']` (never raw arbitrary addresses from form JSON), interpolates safe plain-text `{{field}}` placeholders, and dispatches via `PapiHost\MailService`.
3. **`webhook`**: Resolves `webhook_alias` strictly against `config['forms']['webhook_aliases']`, validates the resolved HTTPS URL & DNS via `ProxySecurityGuard::resolveAndValidateTarget()` with `CURLOPT_RESOLVE` IP pinning, signs the payload with optional `X-PapiHost-Form-Signature` (HMAC-SHA256), and enforces a `5s` timeout.

---

## 4. Storage Layout (Outside `public/` — Zero Extra Webroot Files)

```text
storage/domains/<sanitized-host>/
├── index.html                  # Existing single_html payload
├── site.zip                    # Existing zip_site archive (may contain .papihost/forms/*.json)
├── forms/                      # Private compiled/override form JSONs (outside public/)
│   ├── contact.json            # Admin/MCP override or synced proxy form spec
│   └── _manifest.json          # Index of discovered ZIP + override + synced forms & SHA-256 hashes
└── forms.sqlite                # Created lazily on first submission (journal_mode=DELETE)
    ├── form_submissions        # id, form_id, collection, payload_json, meta_json, actions_json, ip_hash, created_at
    └── form_rate_limits        # key_hash, window_start, count (auto-pruned)
```

---

## 5. Security Hardening Matrix

| Threat Vector | Defense Enforced |
| :--- | :--- |
| **Exposure of `private` backend rules** | `GET /_forms/<id>.json` strips everything outside `schema_version`, `id`, `version_hash`, and `public`. Inside `site.zip`, `.papihost/` is blocked by `SafePath::normalizePublicUri()` and `zip_docroot` confinement. |
| **Secret leakage in JSON / proxy origins** | Form JSON only accepts alias identifiers (`to_alias`, `webhook_alias`, `^[a-z0-9_-]{1,64}$`). Real emails, webhook URLs, and bearer headers live exclusively in `config/config.php` outside `public/`. |
| **Code execution / `eval()` injection** | Strictly declarative JSON allowlist for field types, operators, and actions. Zero PHP/JS code execution, zero template engine `eval`. |
| **CSRF & Cached-Page Token Reuse** | Pages remain cacheable at `0 ms` because tokens are NOT baked into HTML. `GET /_forms/token` (`no-store`) mints an HMAC-SHA256 token bound to `host|form_id|issued_at|nonce`; `POST /_forms/<id>/submit` validates `Origin`/`Sec-Fetch-Site`, token signature, TTL (`<= 2h`), and optional `min_submit_sec`. |
| **Spam & Flooding** | Honeypot field (`_hp_field`, rejected silently with `200` fake-ok or `422`), minimum fill delay (`min_submit_sec`), and per-IP-hash + per-form sliding-window rate limits in `forms.sqlite`. |
| **SSRF / DNS Rebinding on Webhooks & Proxy Sync** | Both `domains.forms.sync` (fetching `/.papihost/forms/...` from proxy origin) and `webhook` action execution run through `ProxySecurityGuard::resolveAndValidateTarget()` + `CURLOPT_RESOLVE` IP pinning, blocking all private/loopback/metadata/self-managed IPs. |
| **Open Redirects** | `private.response.success_redirect` only accepts relative same-origin paths starting with `/` (and never `//` or `javascript:`). |
| **XSS in Rendered Forms & Builder** | Both `/_forms/runtime.js` and the PHP `/forms-builder` webapp construct DOM nodes via `document.createElement` + `textContent` (never `innerHTML` on untrusted strings); Next.js Form Builder uses safe React JSX bindings. |
| **Email Header Injection** | All outbound emails go through `PapiHost\MailService`, which strips `\r\n`, enforces fixed verified `From:`, validates `Reply-To`, and applies hourly quotas. |
| **Privilege Escalation on `/mcp` & `/api`** | All `domains.forms.*` write/read-submission tools sit strictly inside `McpServer::ROOT_ADMIN_ONLY_TOOLS` and `WRITE_ACTIONS` (honoring `read_only`). Read-only `papihost_forms_schema` and `papihost_forms_validate` allow safe offline authoring checks. |

---

## 6. Control-Plane Parity (REST API, MCP & Next.js Console)

| REST API Action (`/api/<action>`) | Native PHP MCP Tool (`/mcp`) | Scope / Write | Purpose |
| :--- | :--- | :--- | :--- |
| `domains.forms.schema` | `papihost_forms_schema` | Read | Returns formal JSON Schema v1.0, field/action catalog, and starter template. |
| `domains.forms.capabilities` | `papihost_forms_capabilities` | Root Admin / Read | Returns configured `email_aliases`, `webhook_aliases`, limits, and builder URL. |
| `domains.forms.validate` | `papihost_forms_validate` | Read | Validates a candidate Form JSON and returns normalized schema + public projection + errors. |
| `domains.forms.list` | `papihost_forms_list` | Root Admin / Read | Lists all active forms for a domain (showing source: `override`, `zip_site`, or `proxy_sync`) and submission counts. |
| `domains.forms.get` | `papihost_forms_get` | Root Admin / Read | Fetches a single form's full JSON definition, source, and embed snippet. |
| `domains.forms.upsert` | `papihost_forms_upsert` | Root Admin / **Write** | Validates and atomically saves a form JSON override under `storage/domains/<host>/forms/<id>.json` and purges cached public schema. |
| `domains.forms.delete` | `papihost_forms_delete` | Root Admin / **Write** | Deletes a domain form override and purges cached public schema. |
| `domains.forms.sync` | `papihost_forms_sync` | Root Admin / **Write** | Discovers & validates `.papihost/forms/*.json` from `site.zip` (for `zip_site`) or fetches from `proxy_target_url` via `ProxySecurityGuard` (for `proxy`). |
| `domains.forms.submissions` | `papihost_forms_submissions` | Root Admin / Read | Lists paginated submissions from `storage/domains/<host>/forms.sqlite` (filterable by `form_id`). |
