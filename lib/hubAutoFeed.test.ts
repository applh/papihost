import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildAiStudioPromptSnippet,
  buildGitHubActionYaml,
  buildWebhookCronSnippet,
  normalizeAutoFeedConfig,
  sanitizeDistilledCandidate,
} from './hubAutoFeed';

test('normalizeAutoFeedConfig applies defaults and normalizes URLs', () => {
  const cfg = normalizeAutoFeedConfig({
    mcpUrl: 'applh.com/mcp/',
    projectName: '  my-app!@#  ',
    schedule: 'daily',
  });
  assert.equal(cfg.mcpUrl, 'https://applh.com/mcp');
  assert.equal(cfg.projectName, 'my-app');
  assert.equal(cfg.schedule, 'daily');
});

test('buildAiStudioPromptSnippet references onboarding resource and project name', () => {
  const cfg = normalizeAutoFeedConfig({
    mcpUrl: 'https://applh.com/mcp',
    projectName: 'applh-portal',
  });
  const prompt = buildAiStudioPromptSnippet(cfg);
  assert.match(prompt, /https:\/\/applh\.com\/mcp/);
  assert.match(prompt, /papihost:\/\/standards\/onboarding/);
  assert.match(prompt, /papihost_kb_publish/);
  assert.match(prompt, /incremental-refactoring-tripwires-and-agent-friendly-patterns/);
  assert.match(prompt, /structured-agent-decision-prompts-with-pros-cons-and-recommendation/);
  assert.match(prompt, /applh-portal/);
});

test('buildGitHubActionYaml supports weekly, daily, and on_push schedules', () => {
  const weekly = buildGitHubActionYaml(
    normalizeAutoFeedConfig({
      autofeedUrl: 'https://console.applh.com/api/hub/autofeed',
      projectName: 'applh-site',
      schedule: 'weekly',
    })
  );
  assert.match(weekly, /cron: '0 7 \* \* 1'/);
  assert.match(weekly, /PAPIHOST_MCP_TOKEN/);
  assert.match(weekly, /https:\/\/console\.applh\.com\/api\/hub\/autofeed/);

  const daily = buildGitHubActionYaml(
    normalizeAutoFeedConfig({ schedule: 'daily', projectName: 'applh-site' })
  );
  assert.match(daily, /cron: '0 3 \* \* \*'/);

  const onPush = buildGitHubActionYaml(
    normalizeAutoFeedConfig({ schedule: 'on_push', projectName: 'applh-site' })
  );
  assert.match(onPush, /branches: \[main\]/);
});

test('buildWebhookCronSnippet embeds schedule interval and optional hostId', () => {
  const snippet = buildWebhookCronSnippet(
    normalizeAutoFeedConfig({
      autofeedUrl: 'https://console.applh.com/api/hub/autofeed',
      projectName: 'applh-blog',
      schedule: 'daily',
      hostId: 'host_applh_prod',
    })
  );
  assert.match(snippet, /"interval_seconds": 86400/);
  assert.match(snippet, /"hostId": "host_applh_prod"/);
});

test('sanitizeDistilledCandidate returns skip when novelty gate rejects notes', () => {
  const result = sanitizeDistilledCandidate(
    {
      should_publish: false,
      skip_reason: 'Only minor CSS typo fixes with no reusable pattern.',
    },
    [],
    'applh-site'
  );
  assert.equal(result.should_publish, false);
  assert.equal(result.mode, 'skip');
  assert.equal(result.standard, null);
  assert.match(result.skip_reason, /minor CSS typo/i);
});

test('sanitizeDistilledCandidate detects existing slug and sets expected_version', () => {
  const result = sanitizeDistilledCandidate(
    {
      should_publish: true,
      slug: 'sqlite-delete-journal-nfs',
      title: 'Use SQLite DELETE Journal Mode on Shared NFS Hosting',
      category: 'database',
      severity: 'must',
      tags: ['SQLite', 'IONOS', 'NFS'],
      summary: 'Prefer DELETE journal mode with busy_timeout=5000 on NFS-backed shared PHP hosts.',
      content_markdown: '### Rule\nConfigure `PRAGMA journal_mode = DELETE;` and `PRAGMA busy_timeout = 5000;` on shared hosting.',
      examples_markdown: '```sql\nPRAGMA journal_mode = DELETE;\n```',
      anti_patterns_markdown: '- Avoid WAL mode on network filesystems.',
      change_note: 'Added busy_timeout recommendation.',
    },
    [
      {
        slug: 'sqlite-delete-journal-nfs',
        title: 'SQLite DELETE Journal Mode on Shared NFS',
        version: 3,
      },
    ],
    'applh-site'
  );

  assert.equal(result.should_publish, true);
  assert.equal(result.mode, 'update');
  assert.equal(result.matched_existing_slug, 'sqlite-delete-journal-nfs');
  assert.equal(result.expected_version, 3);
  assert.equal(result.secret_findings.length, 0);
  assert.deepEqual(result.standard?.tags, ['sqlite', 'ionos', 'nfs']);
});

test('sanitizeDistilledCandidate flags leaked secrets in generated content', () => {
  const result = sanitizeDistilledCandidate(
    {
      should_publish: true,
      title: 'Configure MCP Authentication Header',
      category: 'security',
      severity: 'must',
      summary: 'Always send Bearer token from server-side secrets.',
      content_markdown: 'Use `Authorization: Bearer ph_mcp_1234567890abcdef123456` in your headers.',
    },
    [],
    'applh-site'
  );

  assert.equal(result.should_publish, true);
  assert.ok(result.secret_findings.length >= 1);
});
