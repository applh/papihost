import test from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import {
  EXAMPLE_PLUGINS,
  buildExamplePluginZip,
  getExamplePluginById,
} from './examplePlugins';
import {
  scanPhpPluginFiles,
  validatePluginManifest,
  validateSiteAppArchiveFiles,
} from './pluginManifest';

test('all 19 built-in example plugins pass manifest validation and PHP security scan with zero blocked findings', () => {
  assert.equal(EXAMPLE_PLUGINS.length, 19);

  const slugs = EXAMPLE_PLUGINS.map((p) => p.slug);
  assert.deepEqual(slugs, [
    'security-headers',
    'maintenance-banner',
    'seo-redirects',
    'webhook-audit',
    'privacy-analytics',
    'consent-compliance',
    'i18n-locale-router',
    'sitemap-seo-suite',
    'site-search-index',
    'content-collections-cms',
    'webapp-auth-gate',
    'commerce-checkout-bridge',
    'cache-warmer-edge',
    'community-comments-feedback',
    'forms-attachments-captcha',
    'site-app-starter',
    'status-portal-site',
    'docs-kb-site',
    'client-portal-site',
  ]);

  const siteApps = EXAMPLE_PLUGINS.filter((p) => Boolean(p.manifest.site));
  assert.equal(siteApps.length, 4);

  for (const example of EXAMPLE_PLUGINS) {
    const manifestValidation = validatePluginManifest(example.manifest);
    assert.equal(
      manifestValidation.ok,
      true,
      `Example plugin "${example.slug}" failed manifest validation: ${manifestValidation.errors.join('; ')}`
    );

    if (manifestValidation.normalized?.site) {
      const siteCheck = validateSiteAppArchiveFiles(
        manifestValidation.normalized,
        Object.keys(example.files)
      );
      assert.equal(
        siteCheck.ok,
        true,
        `Site App "${example.slug}" failed static/PHP separation: ${siteCheck.errors.join('; ')}`
      );
      if (example.slug === 'status-portal-site') {
        assert.deepEqual(siteCheck.detectedForms, ['subscribe']);
      }
      if (example.slug === 'docs-kb-site') {
        assert.deepEqual(siteCheck.detectedForms, ['doc-request']);
      }
      if (example.slug === 'client-portal-site') {
        assert.deepEqual(siteCheck.detectedForms, ['project-brief']);
      }
    }

    const scan = scanPhpPluginFiles(example.files);
    assert.equal(
      scan.blocked,
      false,
      `Example plugin "${example.slug}" triggered blocked PHP scan finding: ${JSON.stringify(scan.findings)}`
    );
    assert.equal(scan.ok, true);
    assert.equal(
      scan.risk_level,
      'clean',
      `Example plugin "${example.slug}" has unexpected scan findings: ${JSON.stringify(scan.findings)}`
    );
    assert.ok(scan.files_scanned >= 1);
    assert.ok(example.files['plugin.json'], `${example.slug} missing plugin.json`);
    assert.ok(example.files['plugin.php'], `${example.slug} missing plugin.php`);
    assert.ok(example.files['README.md'], `${example.slug} missing README.md`);
    assert.ok(
      example.files['plugin.php'].includes('declare(strict_types=1);'),
      `${example.slug} plugin.php should declare strict_types=1`
    );
  }
});

test('buildExamplePluginZip generates valid ZIP archives containing plugin.json, plugin.php, README.md, and Site App static assets', async () => {
  for (const example of EXAMPLE_PLUGINS) {
    const lookedUp = getExamplePluginById(example.id);
    assert.ok(lookedUp);
    assert.equal(lookedUp.slug, example.slug);

    const buffer = await buildExamplePluginZip(example.id);
    assert.ok(Buffer.isBuffer(buffer), `Expected Buffer for ${example.id}`);
    assert.equal(buffer[0], 0x50); // 'P'
    assert.equal(buffer[1], 0x4b); // 'K'

    const zip = await JSZip.loadAsync(buffer);
    const manifestRaw = await zip.file('plugin.json')?.async('string');
    const phpRaw = await zip.file('plugin.php')?.async('string');
    const readmeRaw = await zip.file('README.md')?.async('string');

    assert.ok(manifestRaw, `ZIP for ${example.slug} missing plugin.json`);
    assert.ok(phpRaw, `ZIP for ${example.slug} missing plugin.php`);
    assert.ok(readmeRaw, `ZIP for ${example.slug} missing README.md`);

    const parsed = JSON.parse(manifestRaw);
    assert.equal(parsed.slug, example.slug);
    assert.equal(validatePluginManifest(parsed).ok, true);

    if (example.manifest.site) {
      assert.ok(await zip.file('site/index.html')?.async('string'), `${example.slug} missing site/index.html`);
      assert.ok(await zip.file('site/assets/styles.css')?.async('string'), `${example.slug} missing site/assets/styles.css`);
      assert.ok(await zip.file('site/assets/app.js')?.async('string'), `${example.slug} missing site/assets/app.js`);
    }
    if (example.slug === 'status-portal-site') {
      assert.ok(await zip.file('site/.papihost/forms/subscribe.json')?.async('string'));
    }
    if (example.slug === 'docs-kb-site') {
      assert.ok(await zip.file('site/docs/getting-started.html')?.async('string'));
      assert.ok(await zip.file('site/.papihost/forms/doc-request.json')?.async('string'));
    }
    if (example.slug === 'client-portal-site') {
      assert.ok(await zip.file('site/.papihost/forms/project-brief.json')?.async('string'));
    }
  }

  await assert.rejects(() => buildExamplePluginZip('non-existent-plugin'), /Unknown example plugin/i);
});
