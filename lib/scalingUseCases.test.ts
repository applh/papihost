import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildPluginBriefMarkdown,
  computeAllTierReadiness,
  computeTierReadiness,
  CORE_RUNTIME_GAPS,
  filterScalingUseCases,
  getMissingPluginBySlug,
  getMissingPluginsForTier,
  getScaleTierById,
  MISSING_PLUGINS,
  SCALE_TIERS,
  SCALING_USE_CASES,
  validateAllMissingPluginManifests,
} from './scalingUseCases';
import { EXAMPLE_PLUGINS } from './examplePlugins';

test('defines all four scaling tiers (1, 10, 100, 1000) with complete hosting budgets', () => {
  assert.deepEqual(
    SCALE_TIERS.map((t) => t.id),
    ['1', '10', '100', '1000']
  );

  for (const tier of SCALE_TIERS) {
    assert.ok(tier.popularWebsites.length >= 3, `Tier ${tier.id} needs popular websites`);
    assert.ok(tier.popularWebApps.length >= 3, `Tier ${tier.id} needs popular webapps`);
    assert.ok(tier.recommendedModes.length >= 2, `Tier ${tier.id} needs recommended modes`);
    assert.ok(tier.primaryBottlenecks.length >= 2, `Tier ${tier.id} needs bottlenecks`);
    assert.equal(getScaleTierById(tier.id).id, tier.id);
  }
});

test('every missing plugin blueprint has a valid Plugin Manifest v1.0', () => {
  assert.ok(MISSING_PLUGINS.length >= 8, 'Expected comprehensive missing plugin blueprints');
  const results = validateAllMissingPluginManifests();
  for (const res of results) {
    assert.equal(
      res.ok,
      true,
      `Plugin "${res.slug}" failed Manifest v1.0 validation: ${res.errors.join('; ')}`
    );
    assert.equal(res.errors.length, 0);
  }
});

test('every plugin blueprint in MISSING_PLUGINS is now shipped in EXAMPLE_PLUGINS and all use cases map to valid slugs', () => {
  const existingSlugs = new Set(EXAMPLE_PLUGINS.map((p) => p.slug));
  const blueprintSlugs = new Set(MISSING_PLUGINS.map((p) => p.slug));

  // Every defined scale plugin blueprint is now shipped as a built-in plugin in EXAMPLE_PLUGINS
  for (const slug of blueprintSlugs) {
    assert.equal(
      existingSlugs.has(slug),
      true,
      `Blueprint plugin "${slug}" must be implemented in EXAMPLE_PLUGINS`
    );
  }

  for (const uc of SCALING_USE_CASES) {
    assert.ok(uc.tiers.length > 0, `Use case ${uc.id} must apply to at least one tier`);
    assert.ok(uc.codebaseRefs.length > 0, `Use case ${uc.id} must cite real codebase files`);

    if (uc.coverageStatus === 'available_plugin') {
      assert.ok(
        uc.existingPluginSlugs && uc.existingPluginSlugs.length > 0,
        `Use case ${uc.id} marked available_plugin must cite existingPluginSlugs`
      );
      for (const slug of uc.existingPluginSlugs) {
        assert.equal(existingSlugs.has(slug), true, `Unknown existing plugin slug "${slug}"`);
      }
    }

    if (uc.coverageStatus === 'missing_plugin' || uc.coverageStatus === 'partial') {
      assert.ok(
        uc.missingPluginSlugs && uc.missingPluginSlugs.length > 0,
        `Use case ${uc.id} marked ${uc.coverageStatus} must map to missingPluginSlugs`
      );
      for (const slug of uc.missingPluginSlugs) {
        assert.equal(blueprintSlugs.has(slug), true, `Unknown blueprint plugin slug "${slug}"`);
      }
    }
  }
});

test('every plugin blueprint resolves at least one documented use case and all 6 core runtime upgrades are implemented', () => {
  const useCaseIds = new Set(SCALING_USE_CASES.map((u) => u.id));
  for (const plugin of MISSING_PLUGINS) {
    assert.ok(plugin.resolvesUseCaseIds.length > 0);
    for (const id of plugin.resolvesUseCaseIds) {
      assert.equal(useCaseIds.has(id), true, `Plugin ${plugin.slug} references unknown use case ${id}`);
    }
  }

  assert.equal(CORE_RUNTIME_GAPS.length, 6);
  for (const gap of CORE_RUNTIME_GAPS) {
    assert.equal(gap.implemented, true, `Core runtime upgrade ${gap.id} should be marked implemented`);
    assert.ok(gap.unblocksPlugins.length > 0);
    for (const slug of gap.unblocksPlugins) {
      assert.ok(getMissingPluginBySlug(slug), `Core gap ${gap.id} references unknown plugin ${slug}`);
    }
  }
});

test('all four scale tiers achieve 100% readiness after implementing core runtime upgrades and all 11 scale plugins', () => {
  const summaries = computeAllTierReadiness();
  assert.equal(summaries.length, 4);

  const t1 = computeTierReadiness('1');
  const t10 = computeTierReadiness('10');
  const t100 = computeTierReadiness('100');
  const t1000 = computeTierReadiness('1000');

  assert.equal(t1.readinessPercent, 100);
  assert.equal(t10.readinessPercent, 100);
  assert.equal(t100.readinessPercent, 100);
  assert.equal(t1000.readinessPercent, 100);
  assert.ok(t1000.totalUseCases >= t1.totalUseCases, '1000-page tier should require more use cases than 1-page tier');
  assert.ok(getMissingPluginsForTier('1000').length > getMissingPluginsForTier('1').length);

  for (const s of summaries) {
    assert.equal(
      s.availableCoreCount + s.availablePluginCount + s.partialCount + s.missingPluginCount,
      s.totalUseCases
    );
    assert.equal(s.partialCount, 0);
    assert.equal(s.missingPluginCount, 0);
  }
});

test('filterScalingUseCases filters accurately by tier, appType, status, category, and query', () => {
  const all = filterScalingUseCases();
  assert.equal(all.length, SCALING_USE_CASES.length);

  const pluginCovered = filterScalingUseCases({ status: 'available_plugin' });
  assert.ok(pluginCovered.length >= 15);
  assert.ok(pluginCovered.every((u) => u.coverageStatus === 'available_plugin'));

  const missingOnly = filterScalingUseCases({ status: 'missing_plugin' });
  assert.equal(missingOnly.length, 0);

  const searchMatches = filterScalingUseCases({ tier: '1000', query: 'search' });
  assert.ok(searchMatches.some((u) => u.id === 'full-text-faceted-search'));

  const webappOnly = filterScalingUseCases({ appType: 'webapp' });
  assert.ok(webappOnly.every((u) => u.appType === 'webapp' || u.appType === 'both'));
  assert.ok(webappOnly.some((u) => u.id === 'end-user-auth-rbac'));
  assert.equal(
    webappOnly.some((u) => u.id === 'rss-atom-feeds'),
    false,
    'website-only use cases should be excluded when filtering for webapp'
  );
});

test('buildPluginBriefMarkdown produces complete markdown with manifest JSON block', () => {
  const searchPlugin = getMissingPluginBySlug('site-search-index');
  assert.ok(searchPlugin);
  const md = buildPluginBriefMarkdown(searchPlugin);
  assert.match(md, /site-search-index/);
  assert.match(md, /"schema_version": "1\.0"/);
  assert.match(md, /storage_sqlite/);
});
