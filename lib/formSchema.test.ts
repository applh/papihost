import assert from 'node:assert/strict';
import test from 'node:test';
import {
  FORM_TEMPLATES,
  buildEmbedSnippet,
  buildMcpUpsertPayload,
  buildStarterIndexHtml,
  createDefaultField,
  evaluateCondition,
  extractPublicProjection,
  isSafeRelativeRedirect,
  renderTemplate,
  simulateBackendExecution,
  validateFormSpec,
  validateFormSubmission,
  type DomainFormSpec,
} from './formSchema';

test('all built-in FORM_TEMPLATES pass strict v1.0 schema validation', () => {
  assert.ok(FORM_TEMPLATES.length >= 4);
  for (const tpl of FORM_TEMPLATES) {
    const res = validateFormSpec(tpl.spec);
    assert.equal(res.ok, true, `Template "${tpl.key}" failed: ${res.errors.join('; ')}`);
    assert.ok(res.normalized);
    assert.equal(res.normalized.id, tpl.spec.id);
  }
});

test('extractPublicProjection strips all private backend actions and aliases', () => {
  const contact = FORM_TEMPLATES[0].spec;
  const pub = extractPublicProjection(contact) as unknown as Record<string, unknown>;
  assert.equal(pub.id, 'contact');
  assert.equal(pub.schema_version, '1.0');
  assert.equal('private' in pub, false);
  const serialized = JSON.stringify(pub);
  assert.equal(serialized.includes('to_alias'), false);
  assert.equal(serialized.includes('sales'), false);
  assert.equal(serialized.includes('rate_limit'), false);
});

test('validateFormSpec rejects raw email addresses, webhook URLs, and secrets in actions', () => {
  const badEmailAction = {
    ...FORM_TEMPLATES[0].spec,
    private: {
      ...FORM_TEMPLATES[0].spec.private,
      actions: [
        { type: 'send_email', to_alias: 'admin@example.com' },
      ],
    },
  };
  const r1 = validateFormSpec(badEmailAction);
  assert.equal(r1.ok, false);
  assert.ok(r1.errors.some((e) => e.includes('to_alias')));

  const badRawToKey = {
    ...FORM_TEMPLATES[0].spec,
    private: {
      ...FORM_TEMPLATES[0].spec.private,
      actions: [
        { type: 'send_email', to_alias: 'sales', to: 'secret@example.com' },
      ],
    },
  };
  const r2 = validateFormSpec(badRawToKey);
  assert.equal(r2.ok, false);
  assert.ok(r2.errors.some((e) => e.includes('forbidden')));

  const badWebhookUrl = {
    ...FORM_TEMPLATES[0].spec,
    private: {
      ...FORM_TEMPLATES[0].spec.private,
      actions: [
        { type: 'webhook', webhook_alias: 'https://hooks.slack.com/services/123' },
      ],
    },
  };
  const r3 = validateFormSpec(badWebhookUrl);
  assert.equal(r3.ok, false);
  assert.ok(r3.errors.some((e) => e.includes('webhook_alias')));
});

test('isSafeRelativeRedirect blocks open redirects and dangerous schemes', () => {
  assert.equal(isSafeRelativeRedirect(''), true);
  assert.equal(isSafeRelativeRedirect('/thanks'), true);
  assert.equal(isSafeRelativeRedirect('/thank-you?source=contact#top'), true);

  assert.equal(isSafeRelativeRedirect('https://evil.example/phish'), false);
  assert.equal(isSafeRelativeRedirect('//evil.example/phish'), false);
  assert.equal(isSafeRelativeRedirect('javascript:alert(1)'), false);
  assert.equal(isSafeRelativeRedirect('/\\evil.example'), false);
  assert.equal(isSafeRelativeRedirect('/ok\r\nSet-Cookie: a=1'), false);

  const badRedirectSpec = {
    ...FORM_TEMPLATES[0].spec,
    private: {
      ...FORM_TEMPLATES[0].spec.private,
      response: {
        mode: 'redirect',
        success_redirect: 'https://evil.example',
      },
    },
  };
  const res = validateFormSpec(badRedirectSpec);
  assert.equal(res.ok, false);
  assert.ok(res.errors.some((e) => e.includes('success_redirect')));
});

test('validateFormSpec rejects invalid field names, duplicate names, and broken visible_when refs', () => {
  const spec = {
    ...FORM_TEMPLATES[0].spec,
    public: {
      ...FORM_TEMPLATES[0].spec.public,
      fields: [
        { name: '_hp', type: 'text', label: 'Reserved' },
        { name: 'email', type: 'email', label: 'Email 1' },
        { name: 'email', type: 'email', label: 'Email 2' },
        {
          name: 'note',
          type: 'text',
          label: 'Note',
          visible_when: { field: 'missing_field', op: 'eq', value: 'yes' },
        },
      ],
    },
  };
  const res = validateFormSpec(spec);
  assert.equal(res.ok, false);
  assert.ok(res.errors.some((e) => e.includes('public.fields[0].name')));
  assert.ok(res.errors.some((e) => e.includes('Duplicate field name')));
  assert.ok(res.errors.some((e) => e.includes('unknown field "missing_field"')));
});

test('evaluateCondition and validateFormSubmission respect visible_when conditional requirements', () => {
  const contact = FORM_TEMPLATES[0].spec;

  // When topic is "general", "company" is hidden and NOT required
  assert.equal(
    evaluateCondition(
      { field: 'topic', op: 'eq', value: 'enterprise' },
      { topic: 'general' }
    ),
    false
  );

  const generalResult = validateFormSubmission(contact, {
    full_name: 'Jane Doe',
    email: 'jane@example.com',
    topic: 'general',
    message: 'Hello, I have a quick question about static hosting.',
    privacy_ok: true,
  });
  assert.equal(generalResult.ok, true);
  assert.equal('company' in generalResult.values, false);

  // When topic is "enterprise", "company" becomes visible AND required
  const enterpriseMissing = validateFormSubmission(contact, {
    full_name: 'Jane Doe',
    email: 'jane@example.com',
    topic: 'enterprise',
    message: 'Hello, we need agency hosting for 25 client sites.',
    privacy_ok: true,
  });
  assert.equal(enterpriseMissing.ok, false);
  assert.ok(enterpriseMissing.errors.company);

  const enterpriseValid = validateFormSubmission(contact, {
    full_name: 'Jane Doe',
    email: 'jane@example.com',
    topic: 'enterprise',
    company: 'Northwind Agency',
    message: 'Hello, we need agency hosting for 25 client sites.',
    privacy_ok: true,
  });
  assert.equal(enterpriseValid.ok, true);
  assert.equal(enterpriseValid.values.company, 'Northwind Agency');
});

test('validateFormSubmission enforces email, select options, min_length, and checkbox required', () => {
  const contact = FORM_TEMPLATES[0].spec;
  const bad = validateFormSubmission(contact, {
    full_name: 'A',
    email: 'not-an-email',
    topic: 'injected_option',
    message: 'short',
    privacy_ok: false,
  });
  assert.equal(bad.ok, false);
  assert.ok(bad.errors.full_name);
  assert.ok(bad.errors.email);
  assert.ok(bad.errors.topic);
  assert.ok(bad.errors.message);
  assert.ok(bad.errors.privacy_ok);
});

test('renderTemplate strips CRLF to prevent email header injection', () => {
  const rendered = renderTemplate(
    '[{{host}}] Hello {{name}}',
    { name: 'Bob\r\nBcc: evil@example.com' },
    { host: 'acme.com' }
  );
  assert.equal(rendered.includes('\r'), false);
  assert.equal(rendered.includes('\n'), false);
  assert.equal(rendered, '[acme.com] Hello Bob Bcc: evil@example.com');
});

test('export helpers produce valid embed snippet, HTML page, MCP payload, and mock trace', () => {
  const contact: DomainFormSpec = FORM_TEMPLATES[0].spec;
  const snippet = buildEmbedSnippet(contact.id);
  assert.ok(snippet.includes('<papihost-form id="contact"></papihost-form>'));
  assert.ok(snippet.includes('/_forms/runtime.js'));

  const html = buildStarterIndexHtml(contact);
  assert.ok(html.includes('<!DOCTYPE html>'));
  assert.ok(html.includes('<papihost-form id="contact"></papihost-form>'));

  const mcp = buildMcpUpsertPayload('acme.com', contact);
  assert.equal(mcp.method, 'tools/call');
  const params = mcp.params as { name: string; arguments: { host: string; form: DomainFormSpec } };
  assert.equal(params.name, 'papihost_forms_upsert');
  assert.equal(params.arguments.host, 'acme.com');

  const steps = simulateBackendExecution(
    contact,
    { full_name: 'Alex', email: 'alex@acme.com', topic: 'general', message: 'Hello world!' },
    'acme.com'
  );
  assert.equal(steps.length, 2);
  assert.equal(steps[0].action, 'save_db');
  assert.equal(steps[1].action, 'send_email');
});

test('createDefaultField generates unique field names', () => {
  const f1 = createDefaultField('email', ['email']);
  assert.equal(f1.name, 'email_2');
  const f2 = createDefaultField('select', ['select']);
  assert.equal(f2.name, 'select_2');
  assert.ok(f2.options && f2.options.length >= 2);
});
