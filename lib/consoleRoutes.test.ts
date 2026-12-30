import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildConsoleUrl,
  CONSOLE_SECTION_LIST,
  CONSOLE_SECTION_META,
  isNavSection,
  isValidSectionTab,
  parseConsoleSection,
  resolveConsoleAlias,
} from './consoleRoutes';

test('console route registry covers all 16 canonical panels with unique slugs', () => {
  assert.equal(CONSOLE_SECTION_LIST.length, 16);
  const ids = new Set(CONSOLE_SECTION_LIST.map((item) => item.id));
  assert.equal(ids.size, 16);

  for (const item of CONSOLE_SECTION_LIST) {
    assert.equal(isNavSection(item.id), true);
    assert.equal(parseConsoleSection(item.id), item.id);
    assert.equal(CONSOLE_SECTION_META[item.id].title, item.title);
  }
});

test('parseConsoleSection falls back safely to overview on unknown segments', () => {
  assert.equal(parseConsoleSection(null), 'overview');
  assert.equal(parseConsoleSection(''), 'overview');
  assert.equal(parseConsoleSection('unknown-panel'), 'overview');
  assert.equal(parseConsoleSection('MCP'), 'mcp');
});

test('friendly aliases resolve to canonical panels and sub-tabs', () => {
  assert.deepEqual(resolveConsoleAlias('features'), { section: 'agent-hub', tab: 'features' });
  assert.deepEqual(resolveConsoleAlias('standards'), { section: 'agent-hub', tab: 'standards' });
  assert.deepEqual(resolveConsoleAlias('agents'), { section: 'mcp' });
  assert.deepEqual(resolveConsoleAlias('logs'), { section: 'database', tab: 'logs' });
  assert.deepEqual(resolveConsoleAlias('heartbeat'), { section: 'database', tab: 'heartbeat' });
  assert.deepEqual(resolveConsoleAlias('cron'), { section: 'database', tab: 'heartbeat' });
  assert.deepEqual(resolveConsoleAlias('404'), { section: 'database', tab: 'notfound' });
  assert.deepEqual(resolveConsoleAlias('notfound'), { section: 'database', tab: 'notfound' });
  assert.equal(resolveConsoleAlias('nonexistent'), null);
});

test('buildConsoleUrl builds clean panel URLs and omits default or irrelevant query params', () => {
  assert.equal(buildConsoleUrl('mcp'), '/console/mcp');
  assert.equal(buildConsoleUrl('agent-hub', { tab: 'features' }), '/console/agent-hub?tab=features');
  assert.equal(buildConsoleUrl('agent-hub', { tab: 'standards' }), '/console/agent-hub');
  assert.equal(buildConsoleUrl('database', { tab: 'heartbeat' }), '/console/database?tab=heartbeat');
  assert.equal(buildConsoleUrl('database', { tab: 'notfound' }), '/console/database?tab=notfound');
  assert.equal(
    buildConsoleUrl('workspaces', { host: 'host_applh', member: 'alice', tab: 'vfs' }),
    '/console/workspaces?host=host_applh&tab=vfs&member=alice'
  );
  assert.equal(
    buildConsoleUrl('forms', { domain: 'applh.com', member: 'ignored' }),
    '/console/forms?domain=applh.com'
  );
  assert.equal(isValidSectionTab('agent-hub', 'features'), true);
  assert.equal(isValidSectionTab('database', 'heartbeat'), true);
  assert.equal(isValidSectionTab('database', 'notfound'), true);
  assert.equal(isValidSectionTab('agent-hub', 'invalid'), false);
});
