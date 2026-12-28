import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ECOSYSTEM_SHOWCASES,
  filterEcosystemShowcases,
  validateEcosystemShowcases,
} from './ecosystemShowcases';
import { EXAMPLE_PLUGINS } from './examplePlugins';
import { SAMPLE_SITES } from './sampleSites';
import { MCP_TOOLS } from './server/mcpServer';

test('all 5 Ecosystem Showcases pass cross-reference validation against EXAMPLE_PLUGINS and SAMPLE_SITES', () => {
  assert.equal(ECOSYSTEM_SHOWCASES.length, 5);

  const check = validateEcosystemShowcases(ECOSYSTEM_SHOWCASES, EXAMPLE_PLUGINS, SAMPLE_SITES);
  assert.equal(check.ok, true, `Ecosystem validation failed: ${check.errors.join('; ')}`);

  const siteAppStacks = ECOSYSTEM_SHOWCASES.filter((s) => s.domainMode === 'plugin_site');
  const staticStacks = ECOSYSTEM_SHOWCASES.filter((s) => s.domainMode === 'zip_site');
  assert.equal(siteAppStacks.length, 4);
  assert.equal(staticStacks.length, 1);

  const mcpToolNames = new Set<string>(MCP_TOOLS.map((t) => t.name));
  for (const stack of ECOSYSTEM_SHOWCASES) {
    for (const step of stack.mcpPlaybook) {
      assert.ok(
        mcpToolNames.has(step.tool),
        `Ecosystem stack "${stack.id}" references unknown MCP tool "${step.tool}"`
      );
    }
  }
});

test('filterEcosystemShowcases filters accurately by domainMode and free-text query', () => {
  const onlySiteApps = filterEcosystemShowcases(ECOSYSTEM_SHOWCASES, '', 'plugin_site');
  assert.equal(onlySiteApps.length, 4);
  assert.ok(onlySiteApps.every((s) => s.domainMode === 'plugin_site'));

  const onlyStatic = filterEcosystemShowcases(ECOSYSTEM_SHOWCASES, '', 'zip_site');
  assert.equal(onlyStatic.length, 1);
  assert.equal(onlyStatic[0].id, 'static-marketing-plus-plugins');

  const byCustomMount = filterEcosystemShowcases(ECOSYSTEM_SHOWCASES, '/app-api', 'all');
  assert.equal(byCustomMount.length, 1);
  assert.equal(byCustomMount[0].id, 'agency-client-portal-hub');

  const byCompanionSlug = filterEcosystemShowcases(ECOSYSTEM_SHOWCASES, 'sitemap-seo-suite', 'all');
  assert.equal(byCompanionSlug.length, 3);

  const empty = filterEcosystemShowcases(ECOSYSTEM_SHOWCASES, 'nonexistent-keyword-xyz', 'all');
  assert.equal(empty.length, 0);
});

test('validateEcosystemShowcases flags missing plugin slugs, non-site-app bindings, and bad MCP tools', () => {
  const bad = validateEcosystemShowcases(
    [
      {
        ...ECOSYSTEM_SHOWCASES[0],
        id: 'broken-stack',
        siteAppSlug: 'security-headers',
        companionPlugins: [{ slug: 'does-not-exist', role: 'missing', scope: 'host-wide' }],
        mcpPlaybook: [{ step: 'bad', tool: 'invalid_tool', args: {} }],
      },
    ],
    EXAMPLE_PLUGINS,
    SAMPLE_SITES
  );
  assert.equal(bad.ok, false);
  assert.ok(bad.errors.some((e) => e.includes('not a Site App')));
  assert.ok(bad.errors.some((e) => e.includes('unknown companion plugin')));
  assert.ok(bad.errors.some((e) => e.includes('invalid MCP tool')));
});
