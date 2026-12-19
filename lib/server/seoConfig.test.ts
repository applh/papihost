import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  extractSeoFlagFromPhpConfig,
  parseStrictSwitchValue,
  readSeoRuntimeOverride,
  resolveSeoConfig,
  writeSeoRuntimeOverride,
} from './seoConfig';

test('deactivates SEO referencing by default when env var is unset or 0', () => {
  const unset = resolveSeoConfig({ env: {}, phpConfigContent: null, override: null });
  assert.equal(unset.enabled, false);
  assert.equal(unset.source, 'default');

  for (const val of ['0', 'false', 'FALSE', 'off', 'no', 'invalid']) {
    const res = resolveSeoConfig({
      env: { SEO_INDEXING_ENABLED: val },
      phpConfigContent: null,
      override: null,
    });
    assert.equal(res.enabled, false, `Expected SEO_INDEXING_ENABLED=${val} to be deactivated`);
    assert.equal(res.source, 'env');
  }

  assert.equal(parseStrictSwitchValue(''), null);
  assert.equal(parseStrictSwitchValue(undefined), null);
});

test('activates SEO referencing when SEO_INDEXING_ENABLED is 1 or true', () => {
  for (const val of ['1', 'true', 'TRUE', 'yes', 'on']) {
    const res = resolveSeoConfig({
      env: { SEO_INDEXING_ENABLED: val },
      phpConfigContent: null,
      override: null,
    });
    assert.equal(res.enabled, true, `Expected SEO_INDEXING_ENABLED=${val} to activate SEO`);
    assert.equal(res.source, 'env');
    assert.equal(res.envKey, 'SEO_INDEXING_ENABLED');
  }
});

test('explicit SEO_INDEXING_ENABLED=0 overrides config.php true fallback', () => {
  const phpConfig = `<?php return ['seo' => ['allow_bots' => true]];`;
  assert.equal(extractSeoFlagFromPhpConfig(phpConfig), true);

  const fromPhp = resolveSeoConfig({ env: {}, phpConfigContent: phpConfig, override: null });
  assert.equal(fromPhp.enabled, true);
  assert.equal(fromPhp.source, 'config.php');

  const forcedOffByEnv = resolveSeoConfig({
    env: { SEO_INDEXING_ENABLED: '0' },
    phpConfigContent: phpConfig,
    override: null,
  });
  assert.equal(forcedOffByEnv.enabled, false);
  assert.equal(forcedOffByEnv.source, 'env');
});

test('persists and clears runtime admin override cleanly', () => {
  const tmpFile = path.join(os.tmpdir(), `seo-switch-test-${Date.now()}.json`);
  try {
    assert.equal(readSeoRuntimeOverride(tmpFile), null);

    writeSeoRuntimeOverride(true, tmpFile);
    assert.equal(readSeoRuntimeOverride(tmpFile), true);
    const active = resolveSeoConfig({
      env: { SEO_INDEXING_ENABLED: '0' },
      phpConfigContent: null,
      override: readSeoRuntimeOverride(tmpFile),
    });
    assert.equal(active.enabled, true);
    assert.equal(active.source, 'override');

    writeSeoRuntimeOverride(null, tmpFile);
    assert.equal(readSeoRuntimeOverride(tmpFile), null);
  } finally {
    if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
  }
});
