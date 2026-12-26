import assert from 'node:assert/strict';
import test from 'node:test';
import JSZip from 'jszip';
import { buildZipFolderTree } from './domainValidation.ts';
import { validateFormSpec } from './formSchema.ts';
import {
  SAMPLE_SITES,
  buildSampleSiteFiles,
  generateSampleSiteZipUint8Array,
  getSampleSiteById,
  sanitizeSampleCustomization,
} from './sampleSites.ts';

test('all 6 SAMPLE_SITES build clean ZIP archives with valid v1.0 forms and zero filter warnings', async () => {
  assert.equal(SAMPLE_SITES.length, 6);

  for (const sample of SAMPLE_SITES) {
    const { built, bytes } = await generateSampleSiteZipUint8Array(sample.id);
    assert.ok(bytes.byteLength > 200, `ZIP for ${sample.id} should be non-empty`);
    assert.ok(bytes.byteLength < 100 * 1024, `ZIP for ${sample.id} should stay under 100 KB`);
    assert.equal(built.forms.length, sample.formIds.length);

    const loaded = await JSZip.loadAsync(bytes);
    const entries: Array<{ path: string; dir: boolean; size: number }> = [];

    for (const [entryPath, entry] of Object.entries(loaded.files)) {
      const content = entry.dir ? '' : await entry.async('string');
      entries.push({
        path: entryPath,
        dir: entry.dir,
        size: Buffer.byteLength(content, 'utf8'),
      });

      if (entryPath.startsWith('.papihost/forms/') && entryPath.endsWith('.json')) {
        const parsed = JSON.parse(content) as unknown;
        const check = validateFormSpec(parsed);
        assert.equal(
          check.ok,
          true,
          `Embedded form ${entryPath} in ${sample.id} failed validation: ${check.errors.join('; ')}`
        );
      }
    }

    // Verify ZIP inspection detects every form cleanly with zero dotfile/executable warnings
    const tree = buildZipFolderTree(entries);
    assert.equal(tree.ok, true, `buildZipFolderTree failed for ${sample.id}: ${tree.errors.join('; ')}`);
    assert.equal(tree.skipped_dotfiles_count, 0, `${sample.id} should have 0 skipped dotfiles`);
    assert.equal(tree.skipped_executables_count, 0, `${sample.id} should have 0 skipped executables`);
    assert.deepEqual(tree.warnings, [], `${sample.id} should produce 0 static-only warnings`);
    assert.equal(tree.detected_forms_count, sample.formIds.length);
    assert.deepEqual(
      tree.detected_forms.map((f) => f.id).sort(),
      [...sample.formIds].sort()
    );
    assert.equal(tree.suggested_docroot, '');
  }
});

test('sanitizeSampleCustomization escapes unsafe HTML/CSS inputs and enforces alias rules', () => {
  const sample = getSampleSiteById('saas-waitlist');
  assert.ok(sample);

  const sanitized = sanitizeSampleCustomization(sample, {
    siteName: '<script>alert(1)</script> Acme\nCloud',
    tagline: 'Fast "quoted" & <safe> hosting',
    accentColor: 'red; background:url(javascript:alert(1))',
    enableEmail: true,
    emailAlias: 'INVALID ALIAS!',
  });

  // Invalid color falls back to sample default; invalid alias falls back to "default"
  assert.equal(sanitized.accentColor, sample.defaultAccentColor);
  assert.equal(sanitized.emailAlias, 'default');
  assert.equal(sanitized.enableEmail, true);

  const built = buildSampleSiteFiles('saas-waitlist', {
    siteName: '<script>alert(1)</script> Acme',
    tagline: 'Fast "quoted" & safe',
    accentColor: '#10b981',
    enableEmail: true,
    emailAlias: 'sales_team',
  });

  const html = built.files['index.html'];
  assert.ok(!html.includes('<script>alert(1)</script>'), 'Raw script tag must be HTML-escaped');
  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt; Acme'));
  assert.ok(built.files['assets/styles.css'].includes('--accent: #10b981;'));

  const formJson = JSON.parse(built.files['.papihost/forms/waitlist.json']) as {
    private: { actions: Array<{ type: string; to_alias?: string }> };
  };
  assert.equal(formJson.private.actions.length, 2);
  assert.equal(formJson.private.actions[0].type, 'save_db');
  assert.equal(formJson.private.actions[1].type, 'send_email');
  assert.equal(formJson.private.actions[1].to_alias, 'sales_team');
});

test('event-rsvp sample configures PRG redirect to /thanks/ and support-hub bundles two forms', () => {
  const rsvpBuilt = buildSampleSiteFiles('event-rsvp');
  assert.ok(rsvpBuilt.files['thanks/index.html'], 'event-rsvp must include thanks/index.html');
  assert.equal(rsvpBuilt.forms[0].private.response?.mode, 'redirect');
  assert.equal(rsvpBuilt.forms[0].private.response?.success_redirect, '/thanks/');
  assert.ok(rsvpBuilt.files['index.html'].includes('<papihost-form id="rsvp"></papihost-form>'));

  const supportBuilt = buildSampleSiteFiles('support-hub');
  assert.deepEqual(
    supportBuilt.forms.map((f) => f.id).sort(),
    ['bug-report', 'feature-request']
  );
  assert.ok(supportBuilt.files['bugs/index.html'].includes('<papihost-form id="bug-report"></papihost-form>'));
  assert.ok(
    supportBuilt.files['ideas/index.html'].includes('<papihost-form id="feature-request"></papihost-form>')
  );
});

test('high-scale starter kits (editorial-docs-hub and programmatic-directory-kit) include branded 404.html and plugin integration hooks', () => {
  const docsBuilt = buildSampleSiteFiles('editorial-docs-hub');
  assert.ok(docsBuilt.files['404.html'], 'editorial-docs-hub must include branded 404.html');
  assert.ok(docsBuilt.files['docs/index.html'], 'editorial-docs-hub must include docs/index.html');
  assert.ok(docsBuilt.files['blog/index.html'], 'editorial-docs-hub must include blog/index.html');
  assert.ok(
    docsBuilt.files['index.html'].includes('<papihost-form id="docs-feedback"></papihost-form>')
  );

  const dirBuilt = buildSampleSiteFiles('programmatic-directory-kit');
  assert.ok(dirBuilt.files['404.html'], 'programmatic-directory-kit must include branded 404.html');
  assert.ok(dirBuilt.files['directory/index.html'], 'programmatic-directory-kit must include directory/index.html');
  assert.ok(
    dirBuilt.files['submit/index.html'].includes('<papihost-form id="directory-listing"></papihost-form>')
  );
});
