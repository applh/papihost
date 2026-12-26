import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import { buildExamplePluginZip } from './examplePlugins';
import {
  compareSemver,
  isUpdateAvailable,
  PLUGIN_REGISTRY_SCHEMA,
  resolveDomainPluginActivation,
  validateEd25519KeyOrSignatureFormat,
  validatePluginRegistry,
} from './pluginRegistry';
import {
  buildDefaultRegistryFeed,
  generateEd25519Keypair,
  signBufferEd25519,
  verifyBufferEd25519,
} from './server/pluginSigning';

test('Ed25519 keygen, sign, verify round-trip and tamper rejection', () => {
  const kp = generateEd25519Keypair();
  assert.equal(validateEd25519KeyOrSignatureFormat(kp.publicKeyBase64, 32).ok, true);
  assert.equal(validateEd25519KeyOrSignatureFormat(kp.publicKeyHex, 32).ok, true);
  assert.equal(kp.fingerprint.length, 16);

  const payload = Buffer.from('PK\x03\x04papihost-plugin-archive-bytes');
  const sig = signBufferEd25519(payload, kp.privateKeyBase64);

  const sigCheck = validateEd25519KeyOrSignatureFormat(sig, 64);
  assert.equal(sigCheck.ok, true);
  assert.equal(sigCheck.byteLength, 64);

  // Verifies with both base64 and hex public key formats
  assert.equal(verifyBufferEd25519(payload, sig, kp.publicKeyBase64), true);
  assert.equal(verifyBufferEd25519(payload, sig, kp.publicKeyHex), true);

  // Rejects tampered payload or wrong key
  const tampered = Buffer.concat([payload, Buffer.from('x')]);
  assert.equal(verifyBufferEd25519(tampered, sig, kp.publicKeyBase64), false);

  const otherKp = generateEd25519Keypair();
  assert.equal(verifyBufferEd25519(payload, sig, otherKp.publicKeyBase64), false);
});

test('validateEd25519KeyOrSignatureFormat rejects malformed lengths and characters', () => {
  assert.equal(validateEd25519KeyOrSignatureFormat('', 32).ok, false);
  assert.equal(validateEd25519KeyOrSignatureFormat('not-valid!!!', 64).ok, false);
  assert.equal(validateEd25519KeyOrSignatureFormat('deadbeef', 32).ok, false);
  assert.equal(validateEd25519KeyOrSignatureFormat('a'.repeat(64), 32).ok, true);
  assert.equal(validateEd25519KeyOrSignatureFormat('a'.repeat(128), 64).ok, true);
});

test('compareSemver and isUpdateAvailable handle releases and prereleases accurately', () => {
  assert.equal(compareSemver('1.2.0', '1.1.9'), 1);
  assert.equal(compareSemver('2.0.0', '1.9.9'), 1);
  assert.equal(compareSemver('1.0.0', '1.0.0'), 0);
  assert.equal(compareSemver('1.0.0', '1.0.0-beta.1'), 1);
  assert.equal(compareSemver('1.0.0-alpha.1', '1.0.0'), -1);

  assert.equal(isUpdateAvailable('1.0.0', '1.0.1'), true);
  assert.equal(isUpdateAvailable('1.2.0', '1.2.0'), false);
  assert.equal(isUpdateAvailable('2.0.0', '1.9.0'), false);
});

test('buildDefaultRegistryFeed produces a schema-valid feed with real SHA-256 hashes for all 19 built-in plugins', async () => {
  const feed = await buildDefaultRegistryFeed();
  assert.equal(feed.schema, PLUGIN_REGISTRY_SCHEMA);
  assert.equal(feed.plugins.length, 19);

  const validated = validatePluginRegistry(feed);
  assert.equal(validated.ok, true, `Registry validation errors: ${validated.errors.join('; ')}`);
  assert.equal(validated.warnings.length, 0);

  for (const item of feed.plugins) {
    assert.match(item.sha256, /^[a-f0-9]{64}$/);
    assert.ok(item.download_url.startsWith('/api/plugins/examples/'));

    // Freshly built ZIP must produce the exact same SHA-256 as the registry entry
    const freshZip = await buildExamplePluginZip(item.slug);
    const freshSha256 = crypto.createHash('sha256').update(freshZip).digest('hex');
    assert.equal(
      freshSha256,
      item.sha256,
      `Registry SHA-256 mismatch for "${item.slug}"`
    );
  }

  // Wait > 2 seconds (past DOS 2-second ZIP timestamp granularity) to prove deterministic output
  const firstZip = await buildExamplePluginZip('privacy-analytics');
  await new Promise((resolve) => setTimeout(resolve, 2100));
  const secondZip = await buildExamplePluginZip('privacy-analytics');
  assert.equal(Buffer.compare(firstZip, secondZip), 0, 'Example plugin ZIP bytes must be deterministic across time');
});

test('validatePluginRegistry rejects non-HTTPS URLs, bad semver, duplicate slugs, and malformed signatures', () => {
  const res = validatePluginRegistry({
    schema: 'wrong/v0',
    name: '',
    plugins: [
      {
        slug: 'my-plugin',
        name: 'First',
        version: 'bad',
        download_url: 'http://insecure.example.com/a.zip',
        sha256: '1234',
        signature: 'short',
      },
      {
        slug: 'my-plugin',
        name: 'Duplicate',
        version: '1.0.0',
        download_url: 'https://github.com/org/repo/archive/refs/tags/v1.0.0.zip',
      },
    ],
  });
  assert.equal(res.ok, false);
  assert.ok(res.errors.some((e) => e.includes('schema must be')));
  assert.ok(res.errors.some((e) => e.includes('duplicated')));
  assert.ok(res.errors.some((e) => e.includes('https://')));
  assert.ok(res.errors.some((e) => e.includes('signature is invalid')));
});

test('resolveDomainPluginActivation enforces allowlist, forced overrides, and merged settings', () => {
  const baseConfig = {
    enabled: true,
    domainScopeMode: 'allowlist' as const,
    scopedDomains: ['alpha.example.com'],
    globalSettings: { tone: 'info', banner: 'global' },
    domainOverrides: {
      'alpha.example.com': { enabled: null, settings: { banner: 'alpha-custom' } },
      'forced-on.example.com': { enabled: true, settings: { tone: 'warn' } },
      'blocked.example.com': { enabled: false },
    },
  };

  const alpha = resolveDomainPluginActivation(baseConfig, 'HTTPS://ALPHA.EXAMPLE.COM:443/home');
  assert.equal(alpha.active, true);
  assert.equal(alpha.reason, 'allowlist_match');
  assert.deepEqual(alpha.effectiveSettings, { tone: 'info', banner: 'alpha-custom' });

  const unlisted = resolveDomainPluginActivation(baseConfig, 'other.example.com');
  assert.equal(unlisted.active, false);
  assert.equal(unlisted.reason, 'allowlist_miss');

  const forcedOn = resolveDomainPluginActivation(baseConfig, 'forced-on.example.com');
  assert.equal(forcedOn.active, true);
  assert.equal(forcedOn.reason, 'override_enabled');
  assert.deepEqual(forcedOn.effectiveSettings, { tone: 'warn', banner: 'global' });

  const allModeWithBlock = resolveDomainPluginActivation(
    { ...baseConfig, domainScopeMode: 'all' },
    'blocked.example.com'
  );
  assert.equal(allModeWithBlock.active, false);
  assert.equal(allModeWithBlock.reason, 'override_disabled');
});
