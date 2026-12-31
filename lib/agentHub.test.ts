import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildFallbackHubStorageStatus,
  buildUntrustedNotice,
  computeStandardSearchScore,
  isValidHubSlug,
  normalizeHubTags,
  scanHubTextForSecrets,
  slugifyHubTitle,
  validateHubStorageConfigInput,
  validateVersionString,
} from './agentHub';

test('scanHubTextForSecrets blocks tokens, private keys, and inline DSN passwords', () => {
  const findings = scanHubTextForSecrets({
    content_markdown: 'Use Authorization: Bearer ph_mcp_1234567890abcdefghij123456',
    examples_markdown: 'mysql://admin:superSecret99@db.example.com/app',
  });
  assert.ok(findings.length >= 2);
  assert.ok(findings.some((f) => f.ruleId === 'papihost_mcp_token'));
  assert.ok(findings.some((f) => f.ruleId === 'dsn_credentials'));
});

test('scanHubTextForSecrets allows safe redacted placeholder documentation', () => {
  const findings = scanHubTextForSecrets({
    content_markdown: [
      'Always pass `Authorization: Bearer <YOUR_MCP_TOKEN>` over HTTPS.',
      'Load passwords with `getenv("MARIADB_PASS_PROD")` rather than hardcoding.',
      'DSN example: `mysql://user:<PASSWORD>@localhost/app`',
    ].join('\n'),
  });
  assert.equal(findings.length, 0);
});

test('slugifyHubTitle and isValidHubSlug produce valid canonical slugs', () => {
  const slug = slugifyHubTitle('IONOS SQLite DELETE Journal Mode & Backup Checklist!');
  assert.equal(slug, 'ionos-sqlite-delete-journal-mode-backup-checklist');
  assert.equal(isValidHubSlug(slug), true);
  assert.equal(isValidHubSlug('no'), false);
  assert.equal(isValidHubSlug('../escape'), false);
});

test('normalizeHubTags deduplicates, lowercases, and caps tags', () => {
  const tags = normalizeHubTags(['PHP8', 'php8', ' MariaDB ', 'a', 'SQLite/FTS5']);
  assert.deepEqual(tags, ['php8', 'mariadb', 'sqlite-fts5']);
});

test('validateHubStorageConfigInput enforces sqlite defaults and mariadb alias + prefix rules', () => {
  const sqliteCfg = validateHubStorageConfigInput({ driver: 'sqlite' });
  assert.deepEqual(sqliteCfg, {
    driver: 'sqlite',
    mariadb_alias: null,
    table_prefix: 'hub_',
  });

  const mariaCfg = validateHubStorageConfigInput({
    driver: 'mariadb',
    mariadb_alias: 'central_hub',
    table_prefix: 'agent_hub_',
  });
  assert.deepEqual(mariaCfg, {
    driver: 'mariadb',
    mariadb_alias: 'central_hub',
    table_prefix: 'agent_hub_',
  });

  assert.throws(
    () => validateHubStorageConfigInput({ driver: 'mariadb', mariadb_alias: '' }),
    /mariadb_alias is required/
  );
  assert.throws(
    () =>
      validateHubStorageConfigInput({
        driver: 'mariadb',
        mariadb_alias: 'central_hub',
        table_prefix: 'hub_; DROP TABLE',
      }),
    /table_prefix/
  );
});

test('validateVersionString normalizes semver and rejects invalid values', () => {
  assert.equal(validateVersionString('v1.4.0'), '1.4.0');
  assert.equal(validateVersionString(''), null);
  assert.throws(() => validateVersionString('latest-branch'), /Invalid version string/);
});

test('buildUntrustedNotice returns null for verified entries and warning for community', () => {
  assert.equal(buildUntrustedNotice('verified'), null);
  const communityNotice = buildUntrustedNotice('community');
  assert.ok(communityNotice && communityNotice.includes('Community-contributed'));
});

test('computeStandardSearchScore ranks verified matching titles highest and excludes misses', () => {
  const verifiedHit = computeStandardSearchScore(
    {
      title: 'Parameterize All MariaDB Queries',
      slug: 'parameterize-mariadb-queries',
      summary: 'Always use prepared statements.',
      tags: ['mariadb', 'security'],
      category: 'database',
      content_markdown: 'Use PDO native prepared statements.',
      trust_level: 'verified',
      adopted_count: 4,
      helpful_count: 2,
    },
    'mariadb prepared'
  );
  const communityHit = computeStandardSearchScore(
    {
      title: 'MariaDB Tips',
      slug: 'mariadb-tips',
      summary: 'Some notes.',
      tags: ['mariadb'],
      category: 'database',
      content_markdown: 'Prepared statements are good.',
      trust_level: 'community',
      adopted_count: 0,
      helpful_count: 0,
    },
    'mariadb prepared'
  );
  const miss = computeStandardSearchScore(
    {
      title: 'CSS Grid Layout',
      slug: 'css-grid-layout',
      summary: 'Responsive columns.',
      tags: ['frontend'],
      category: 'frontend',
      content_markdown: 'Use gap utilities.',
      trust_level: 'verified',
      adopted_count: 3,
      helpful_count: 1,
    },
    'mariadb prepared'
  );

  assert.ok(verifiedHit > communityHit);
  assert.equal(miss, -1);
});

test('buildFallbackHubStorageStatus derives counts from hub.digest and list totals when storage status is restricted', () => {
  const fromDigest = buildFallbackHubStorageStatus({
    digest: {
      driver: 'mariadb',
      counts: {
        standards_verified: 41,
        standards_community: 3,
        features_open: 2,
        features_shipped: 11,
      },
    },
    standards: [{ trust_level: 'verified' }],
    features: [
      { status: 'submitted', votes_count: 5, comments_count: 2 },
      { status: 'shipped', votes_count: 4, comments_count: 1 },
    ],
  });

  assert.equal(fromDigest.driver, 'mariadb');
  assert.equal(fromDigest.fts_engine, 'mariadb_fulltext');
  assert.equal(fromDigest.storage_status_restricted, true);
  assert.equal(fromDigest.counts.standards_verified, 41);
  assert.equal(fromDigest.counts.standards_community, 3);
  assert.equal(fromDigest.counts.standards_total, 44);
  assert.equal(fromDigest.counts.features_open, 2);
  assert.equal(fromDigest.counts.features_total, 13);
  assert.equal(fromDigest.counts.feature_votes_total, 9);
  assert.equal(fromDigest.counts.feature_comments_total, 3);

  const fromListsOnly = buildFallbackHubStorageStatus({
    digest: null,
    standards: [
      { trust_level: 'verified' },
      { trust_level: 'community' },
      { trust_level: 'community' },
    ],
    features: [
      { status: 'planned', votes_count: 2, comments_count: 0 },
      { status: 'declined', votes_count: 1, comments_count: 1 },
    ],
  });

  assert.equal(fromListsOnly.driver, 'sqlite');
  assert.equal(fromListsOnly.counts.standards_verified, 1);
  assert.equal(fromListsOnly.counts.standards_community, 2);
  assert.equal(fromListsOnly.counts.standards_total, 3);
  assert.equal(fromListsOnly.counts.features_open, 1);
  assert.equal(fromListsOnly.counts.features_total, 2);
  assert.equal(fromListsOnly.counts.feature_votes_total, 3);
});

