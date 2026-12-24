<?php
declare(strict_types=1);

namespace PapiHost\Forms;

/**
 * Self-contained, zero-dependency Visual Form Builder Webapp mountable directly on
 * the PHP host at `/forms-builder` (on `management_hosts` or a dedicated domain).
 *
 * Uses safe DOM construction (createElement / textContent) so it works on any shared
 * PHP host without requiring a Node.js runtime, exporting standard `.papihost/forms/<id>.json`
 * files and `<papihost-form>` embed snippets compatible with zip_site and proxy domains.
 */
final class FormBuilderPage
{
    /** @var array<string, mixed> */
    private readonly array $config;

    /**
     * @param array<string, mixed> $config
     */
    public function __construct(array $config = [])
    {
        $this->config = $config;
    }

    public function render(): never
    {
        $html = $this->buildHtml();
        header('Content-Type: text/html; charset=utf-8');
        header('X-Content-Type-Options: nosniff');
        header('X-Frame-Options: SAMEORIGIN');
        header('Referrer-Policy: no-referrer');
        header('Cache-Control: no-store, max-age=0');
        echo $html;
        exit;
    }

    public function buildHtml(): string
    {
        $formsCfg = is_array($this->config['forms'] ?? null) ? $this->config['forms'] : [];
        $emailAliases = is_array($formsCfg['email_aliases'] ?? null) ? array_keys($formsCfg['email_aliases']) : ['support', 'sales'];
        if ($emailAliases === []) {
            $emailAliases = ['default'];
        }
        $webhookAliases = is_array($formsCfg['webhook_aliases'] ?? null) ? array_keys($formsCfg['webhook_aliases']) : [];

        $bootJson = (string) json_encode([
            'starter' => FormSchemaValidator::getSchemaMetadata()['starter_template'],
            'emailAliases' => array_values(array_map('strval', $emailAliases)),
            'webhookAliases' => array_values(array_map('strval', $webhookAliases)),
            'fieldTypes' => FormSchemaValidator::ALLOWED_FIELD_TYPES,
        ], JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE | JSON_HEX_TAG | JSON_HEX_AMP);

        return <<<HTML
<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="robots" content="noindex, nofollow" />
  <title>PapiHost Form Builder Studio</title>
  <style>
    :root { --bg:#f8fafc; --surface:#ffffff; --border:#e2e8f0; --text:#0f172a; --muted:#475569; --accent:#2563eb; }
    * { box-sizing:border-box; }
    body { margin:0; font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif; background:var(--bg); color:var(--text); }
    header { background:var(--surface); border-bottom:1px solid var(--border); padding:14px 24px; display:flex; align-items:center; justify-content:space-between; gap:16px; }
    header h1 { margin:0; font-size:16px; font-weight:700; }
    .actions { display:flex; gap:8px; flex-wrap:wrap; }
    button { font:inherit; font-size:13px; font-weight:600; padding:8px 14px; border-radius:8px; border:1px solid var(--border); background:var(--surface); color:var(--text); cursor:pointer; }
    button.primary { background:var(--accent); border-color:var(--accent); color:#fff; }
    main { max-width:1280px; margin:0 auto; padding:24px; display:grid; grid-template-columns:1fr 1fr; gap:20px; }
    @media (max-width:960px) { main { grid-template-columns:1fr; } }
    .panel { background:var(--surface); border:1px solid var(--border); border-radius:12px; padding:20px; display:flex; flex-direction:column; gap:14px; }
    .panel h2 { margin:0; font-size:14px; font-weight:700; }
    label { display:flex; flex-direction:column; gap:4px; font-size:12px; font-weight:600; color:var(--muted); }
    input, select, textarea { font:inherit; font-size:13px; padding:8px 10px; border:1px solid #cbd5e1; border-radius:8px; color:var(--text); background:#fff; }
    textarea.code { font-family:ui-monospace,SFMono-Regular,Menlo,monospace; font-size:12px; min-height:320px; background:#0f172a; color:#e2e8f0; border-color:#1e293b; }
    .row { display:grid; grid-template-columns:1fr 1fr; gap:12px; }
    .field-item { border:1px solid var(--border); border-radius:8px; padding:12px; display:flex; flex-direction:column; gap:8px; background:#f8fafc; }
    .field-head { display:flex; align-items:center; justify-content:space-between; gap:8px; }
    .status { font-size:12px; color:#065f46; background:#ecfdf5; border:1px solid #a7f3d0; padding:8px 10px; border-radius:8px; }
    .status.err { color:#991b1b; background:#fef2f2; border-color:#fecaca; }
    pre { margin:0; padding:12px; border-radius:8px; background:#0f172a; color:#e2e8f0; font-size:12px; overflow:auto; }
  </style>
</head>
<body>
  <header>
    <h1>PapiHost Form Builder (PHP Mount)</h1>
    <div class="actions">
      <button type="button" id="btnAddField">+ Add Field</button>
      <button type="button" id="btnCopySnippet">Copy Embed Snippet</button>
      <button type="button" class="primary" id="btnDownloadJson">Download Form JSON</button>
    </div>
  </header>
  <main>
    <section class="panel">
      <h2>Form Identity &amp; Fields</h2>
      <div class="row">
        <label>Form ID (.papihost/forms/&lt;id&gt;.json)<input id="formId" /></label>
        <label>Submit Button Label<input id="submitLabel" /></label>
      </div>
      <label>Form Title<input id="formTitle" /></label>
      <label>Description<input id="formDesc" /></label>
      <div class="row">
        <label>Email Recipient Alias<select id="emailAlias"></select></label>
        <label>Webhook Alias (optional)<select id="webhookAlias"></select></label>
      </div>
      <div id="fieldsList"></div>
    </section>
    <section class="panel">
      <h2>Generated Form Specification (v1.0)</h2>
      <div id="statusBox" class="status">Schema v1.0 ready — save inside your ZIP at .papihost/forms/&lt;id&gt;.json or upload via PapiHost MCP / Console.</div>
      <textarea id="jsonOut" class="code" readonly></textarea>
      <h2>HTML Embed Snippet</h2>
      <pre id="embedOut"></pre>
    </section>
  </main>
  <script>
  (function() {
    const BOOT = {$bootJson};
    const state = JSON.parse(JSON.stringify(BOOT.starter));

    const elId = document.getElementById('formId');
    const elTitle = document.getElementById('formTitle');
    const elDesc = document.getElementById('formDesc');
    const elSubmit = document.getElementById('submitLabel');
    const elEmail = document.getElementById('emailAlias');
    const elWebhook = document.getElementById('webhookAlias');
    const elFields = document.getElementById('fieldsList');
    const elJson = document.getElementById('jsonOut');
    const elEmbed = document.getElementById('embedOut');
    const elStatus = document.getElementById('statusBox');

    function populateSelect(sel, list, allowBlank) {
      sel.textContent = '';
      if (allowBlank) {
        const o = document.createElement('option');
        o.value = '';
        o.textContent = '(None)';
        sel.appendChild(o);
      }
      for (const item of list) {
        const o = document.createElement('option');
        o.value = item;
        o.textContent = item;
        sel.appendChild(o);
      }
    }

    populateSelect(elEmail, BOOT.emailAliases, true);
    populateSelect(elWebhook, BOOT.webhookAliases, true);

    elId.value = state.id;
    elTitle.value = state.public.title;
    elDesc.value = state.public.description || '';
    elSubmit.value = state.public.submit_label || 'Submit';
    const existingEmail = state.private.actions.find(a => a.type === 'send_email');
    elEmail.value = existingEmail ? existingEmail.to_alias : (BOOT.emailAliases[0] || '');

    function rebuildActions() {
      const actions = [{ type: 'save_db', collection: state.id || 'submissions' }];
      if (elEmail.value) {
        const emailField = state.public.fields.find(f => f.type === 'email');
        actions.push({
          type: 'send_email',
          to_alias: elEmail.value,
          subject_template: '[{{host}}] New ' + state.id + ' submission',
          reply_to_field: emailField ? emailField.name : ''
        });
      }
      if (elWebhook.value) {
        actions.push({ type: 'webhook', webhook_alias: elWebhook.value, include_meta: true });
      }
      state.private.actions = actions;
    }

    function syncOutputs() {
      state.id = (elId.value || 'contact').toLowerCase().replace(/[^a-z0-9_-]/g, '');
      state.public.title = elTitle.value || 'Untitled Form';
      state.public.description = elDesc.value || '';
      state.public.submit_label = elSubmit.value || 'Submit';
      rebuildActions();
      elJson.value = JSON.stringify(state, null, 2);
      elEmbed.textContent = '<papihost-form id="' + state.id + '"></papihost-form>\n<script defer src="/_forms/runtime.js"><\/script>';
    }

    function renderFields() {
      elFields.textContent = '';
      state.public.fields.forEach((f, idx) => {
        const box = document.createElement('div');
        box.className = 'field-item';

        const head = document.createElement('div');
        head.className = 'field-head';
        const title = document.createElement('strong');
        title.textContent = (idx + 1) + '. ' + (f.label || f.name) + ' (' + f.type + ')';
        const del = document.createElement('button');
        del.type = 'button';
        del.textContent = 'Remove';
        del.addEventListener('click', () => {
          if (state.public.fields.length <= 1) return;
          state.public.fields.splice(idx, 1);
          renderFields();
          syncOutputs();
        });
        head.appendChild(title);
        head.appendChild(del);

        const row = document.createElement('div');
        row.className = 'row';

        const lName = document.createElement('label');
        lName.textContent = 'Field Name';
        const iName = document.createElement('input');
        iName.value = f.name;
        iName.addEventListener('input', () => {
          f.name = iName.value.toLowerCase().replace(/[^a-z0-9_]/g, '');
          syncOutputs();
        });
        lName.appendChild(iName);

        const lType = document.createElement('label');
        lType.textContent = 'Type';
        const sType = document.createElement('select');
        for (const t of BOOT.fieldTypes) {
          const o = document.createElement('option');
          o.value = t;
          o.textContent = t;
          if (t === f.type) o.selected = true;
          sType.appendChild(o);
        }
        sType.addEventListener('change', () => {
          f.type = sType.value;
          if ((f.type === 'select' || f.type === 'radio') && !f.options) {
            f.options = [{ value: 'option_1', label: 'Option 1' }, { value: 'option_2', label: 'Option 2' }];
          }
          renderFields();
          syncOutputs();
        });
        lType.appendChild(sType);

        row.appendChild(lName);
        row.appendChild(lType);

        const lLabel = document.createElement('label');
        lLabel.textContent = 'Label';
        const iLabel = document.createElement('input');
        iLabel.value = f.label;
        iLabel.addEventListener('input', () => {
          f.label = iLabel.value;
          title.textContent = (idx + 1) + '. ' + (f.label || f.name) + ' (' + f.type + ')';
          syncOutputs();
        });
        lLabel.appendChild(iLabel);

        box.appendChild(head);
        box.appendChild(row);
        box.appendChild(lLabel);
        elFields.appendChild(box);
      });
    }

    [elId, elTitle, elDesc, elSubmit, elEmail, elWebhook].forEach(el => {
      el.addEventListener('input', syncOutputs);
      el.addEventListener('change', syncOutputs);
    });

    document.getElementById('btnAddField').addEventListener('click', () => {
      const n = state.public.fields.length + 1;
      state.public.fields.push({ name: 'field_' + n, type: 'text', label: 'Field ' + n, required: false, max_length: 200 });
      renderFields();
      syncOutputs();
    });

    document.getElementById('btnCopySnippet').addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(elEmbed.textContent || '');
        elStatus.className = 'status';
        elStatus.textContent = 'Embed snippet copied to clipboard.';
      } catch (_) {}
    });

    document.getElementById('btnDownloadJson').addEventListener('click', () => {
      const blob = new Blob([elJson.value + '\n'], { type: 'application/json' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = (state.id || 'form') + '.json';
      a.click();
      URL.revokeObjectURL(a.href);
    });

    renderFields();
    syncOutputs();
  })();
  </script>
</body>
</html>
HTML;
    }
}
