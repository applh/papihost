import test from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import {
  EXAMPLE_PLUGINS,
  buildExamplePluginZip,
  getExamplePluginById,
} from './examplePlugins';
import { scanPhpPluginFiles, validatePluginManifest } from './pluginManifest';

test('all 15 built-in example plugins pass manifest v1.0 validation and PHP security scan with zero blocked findings', () => {
  assert.equal(EXAMPLE_PLUGINS.length, 15);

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
  ]);

  for (const example of EXAMPLE_PLUGINS) {
    const manifestValidation = validatePluginManifest(example.manifest);
    assert.equal(
      manifestValidation.ok,
      true,
      `Example plugin "${example.slug}" failed manifest validation: ${manifestValidation.errors.join('; ')}`
    );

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

test('buildExamplePluginZip generates valid ZIP archives containing plugin.json, plugin.php, and README.md', async () => {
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
  }

  await assert.rejects(() => buildExamplePluginZip('non-existent-plugin'), /Unknown example plugin/i);
});
