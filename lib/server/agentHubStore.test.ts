import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  commentOnHubFeature,
  configureHubStorage,
  createHubFeature,
  endorseHubStandard,
  exportHubStandardsBundle,
  getHubActivity,
  getHubDigest,
  getHubOnboardingBundle,
  getHubProjectAdoptionStatus,
  getHubStandard,
  getHubStandardsBatch,
  getHubStorageStatus,
  publishHubStandard,
  reviewHubStandard,
  reviewHubStandardsBatch,
  searchHubFeatures,
  searchHubStandards,
  triageHubFeature,
  voteHubFeature,
} from './agentHubStore';
import {
  emitHubShareInboxAlert,
  getHubCiStatus,
  getHubProjectDoc,
  ingestHubCiStatus,
  listHubAgentInbox,
  listHubCiStatuses,
  listHubProjectDocs,
  publishHubProjectDoc,
  registerHubProjectProfile,
  sanitizeCiErrorTail,
} from './agentHubCollabStore';

function withTempDataDir(fn: () => void): void {
  const prev = process.env.PAPIHOST_DATA_DIR;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'papihost-hub-test-'));
  process.env.PAPIHOST_DATA_DIR = dir;
  try {
    fn();
  } finally {
    if (prev === undefined) delete process.env.PAPIHOST_DATA_DIR;
    else process.env.PAPIHOST_DATA_DIR = prev;
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('AgentHubStore seeds curated verified standards and defaults to sqlite storage', () => {
  withTempDataDir(() => {
    const status = getHubStorageStatus();
    assert.equal(status.driver, 'sqlite');
    assert.equal(status.table_prefix, 'hub_');
    assert.ok(status.counts.standards_verified >= 8);
    assert.ok(status.counts.features_total >= 4);

    const onboarding = getHubOnboardingBundle({ tier: 'member', actor: 'member:ada', memberId: 'ada' });
    assert.ok(onboarding.count >= 8);
    assert.ok(onboarding.standards.every((s) => s.trust_level === 'verified'));
    const slugs = new Set(onboarding.standards.map((s) => s.slug));
    assert.ok(slugs.has('php-core-static-utilities-and-psr4-hygiene'));
    assert.ok(slugs.has('plugin-psr4-autoloading-and-version-isolation'));
    assert.ok(slugs.has('modular-domain-action-and-mcp-tool-groups'));
    assert.ok(slugs.has('incremental-refactoring-tripwires-and-agent-friendly-patterns'));
    assert.ok(slugs.has('structured-agent-decision-prompts-with-pros-cons-and-recommendation'));

    const registryFeatures = searchHubFeatures({ query: 'Monolithic Application' });
    const registryFeat = registryFeatures.feature_requests.find(
      (f) => f.slug === 'declarative-domain-action-and-mcp-tool-registry'
    );
    assert.ok(registryFeat);
    assert.equal(registryFeat.status, 'shipped');
    assert.equal(registryFeat.shipped_in_version, '1.6.0');

    const allSeedFeatures = searchHubFeatures({ limit: 50 }).feature_requests;
    const strictFeat = allSeedFeatures.find((f) => f.id === 'feat_25811bda90459e47');
    assert.ok(strictFeat, 'Expected feat_25811bda90459e47 in seed state');
    assert.equal(strictFeat.status, 'shipped');
    assert.equal(strictFeat.shipped_in_version, '1.6.1');

    const quotaFeat = allSeedFeatures.find((f) => f.id === 'feat_065fa7294d915211');
    assert.ok(quotaFeat, 'Expected feat_065fa7294d915211 in seed state');
    assert.equal(quotaFeat.status, 'shipped');
    assert.equal(quotaFeat.shipped_in_version, '1.6.1');
  });
});

test('AgentHubStore enforces secret scanning, optimistic locking, verification, and endorsements', () => {
  withTempDataDir(() => {
    assert.throws(
      () =>
        publishHubStandard(
          {
            title: 'Bad Secret Example',
            category: 'security',
            severity: 'must',
            summary: 'This contains a live token and must be rejected.',
            content_markdown: 'Authorization: Bearer ph_mcp_abcdef1234567890abcdef1234',
          },
          { tier: 'member', actor: 'member:ada', memberId: 'ada' }
        ),
      /secret scanner/i
    );

    const pub = publishHubStandard(
      {
        title: 'Pin Outbound Plugin HTTP Calls to Public HTTPS Hosts',
        category: 'security',
        tags: ['plugins', 'ssrf'],
        severity: 'must',
        summary: 'Always route plugin HTTP requests through ProxySecurityGuard.',
        content_markdown: 'Use ProxySecurityGuard with CURLOPT_RESOLVE to block loopback and private metadata IPs.',
        author_project: 'payments-api',
      },
      { tier: 'member', actor: 'member:ada', memberId: 'ada' }
    );
    assert.equal(pub.mode, 'created');
    assert.ok('standard' in pub && pub.standard);
    assert.equal(pub.standard.trust_level, 'community');
    assert.ok(pub.standard.untrusted_notice);

    const slug = pub.standard.slug;

    assert.throws(
      () =>
        publishHubStandard(
          {
            slug,
            title: 'Pin Outbound Plugin HTTP Calls to Public HTTPS Hosts',
            summary: 'Stale version update should conflict cleanly.',
            content_markdown: 'Updated body with stale expected_version.',
            expected_version: 5,
          },
          { tier: 'member', actor: 'member:ada', memberId: 'ada' }
        ),
      /Version conflict/
    );

    const rev2 = publishHubStandard(
      {
        slug,
        title: 'Pin Outbound Plugin HTTP Calls to Public HTTPS Hosts',
        category: 'security',
        tags: ['plugins', 'ssrf'],
        severity: 'must',
        summary: 'Always route plugin HTTP requests through ProxySecurityGuard with IP pinning.',
        content_markdown: 'Use ProxySecurityGuard with CURLOPT_RESOLVE and enforce strict allowlists in config.php.',
        expected_version: 1,
        change_note: 'Added allowlist note',
      },
      { tier: 'member', actor: 'member:grace', memberId: 'grace' }
    );
    assert.ok('standard' in rev2 && rev2.standard);
    assert.equal(rev2.standard.version, 2);
    assert.equal(rev2.revisions?.length, 2);

    const reviewed = reviewHubStandard(
      { slug, trust_level: 'verified', moderation_notes: 'Approved platform standard.' },
      { tier: 'root_admin', actor: 'root_admin' }
    );
    assert.ok('standard' in reviewed);
    assert.equal(reviewed.standard.trust_level, 'verified');
    assert.equal(reviewed.standard.untrusted_notice, null);

    const endorsed = endorseHubStandard(
      { slug, kind: 'adopted', project_name: 'billing-worker' },
      { tier: 'member', actor: 'member:grace', memberId: 'grace' }
    );
    assert.equal(endorsed.adopted_count, 1);

    const fetched = getHubStandard(slug);
    assert.equal(fetched.standard.adopted_count, 1);
  });
});

test('AgentHubStore supports feature requests, voting, commenting, triage, and storage binding', () => {
  withTempDataDir(() => {
    const created = createHubFeature(
      {
        title: 'Add JSON Schema diff preview to domain forms sync',
        problem_statement: 'Agents syncing forms.json across staging and production want a structural diff before overwriting.',
        proposed_solution: 'Extend papihost_forms_sync with dry_run diff output.',
        target_area: 'mcp_tools',
        priority: 'medium',
        use_case_project: 'marketing-sites',
      },
      { tier: 'member', actor: 'member:ada', memberId: 'ada' }
    );
    assert.ok('feature_request' in created);
    const featId = created.feature_request.id;
    assert.equal(created.feature_request.votes_count, 1);

    const voted = voteHubFeature(
      { id: featId, project_name: 'docs-hub', use_case_note: 'Prevents accidental form field drops.' },
      { tier: 'member', actor: 'member:grace', memberId: 'grace' }
    );
    assert.equal(voted.votes_count, 2);

    const cmt = commentOnHubFeature(
      { id: featId, body_markdown: 'Suggest returning added/removed field IDs in structuredContent.' },
      { tier: 'member', actor: 'member:grace', memberId: 'grace' }
    );
    assert.ok(cmt.comment && cmt.comment.id.startsWith('cmt_'));

    const triaged = triageHubFeature(
      {
        id: featId,
        status: 'in_progress',
        priority: 'high',
        admin_response: 'In progress for v1.5.0.',
      },
      { tier: 'root_admin', actor: 'root_admin' }
    );
    assert.ok('feature_request' in triaged);
    assert.equal(triaged.feature_request.status, 'in_progress');
    assert.equal(triaged.feature_request.priority, 'high');

    const listed = searchHubFeatures({ query: 'domain forms sync' });
    assert.equal(listed.count, 1);

    const switched = configureHubStorage(
      {
        driver: 'mariadb',
        mariadb_alias: 'central_hub',
        table_prefix: 'agent_hub_',
        migrate_from_sqlite: true,
      },
      'root_admin'
    );
    assert.equal(switched.driver, 'mariadb');
    assert.equal(switched.mariadb_alias, 'central_hub');
    assert.equal(switched.table_prefix, 'agent_hub_');

    const stdSearch = searchHubStandards({ query: 'SQLite' });
    assert.equal(stdSearch.driver, 'mariadb');
    assert.ok(stdSearch.count >= 1);
  });
});

test('AgentHubStore allows admin explicit trust_level=community drafts and blocks member verified escalation', () => {
  withTempDataDir(() => {
    const adminDraft = publishHubStandard(
      {
        title: 'Admin Community Draft Standard',
        category: 'mcp',
        severity: 'should',
        summary: 'Admins can publish drafts as community for human review before verification.',
        content_markdown: 'Explicitly setting trust_level="community" keeps newly published admin drafts out of verified onboarding.',
        trust_level: 'community',
        author_project: 'SERVANT',
      },
      { tier: 'admin', actor: 'php-mcp-admin:agent' }
    );
    assert.equal(adminDraft.mode, 'created');
    assert.ok('standard' in adminDraft && adminDraft.standard);
    assert.equal(adminDraft.standard.trust_level, 'community');
    assert.equal(adminDraft.standard.verified_by, null);
    assert.equal(adminDraft.standard.verified_at, null);
    assert.ok(adminDraft.standard.untrusted_notice);

    const promoted = publishHubStandard(
      {
        slug: adminDraft.standard.slug,
        title: 'Admin Community Draft Standard',
        category: 'mcp',
        severity: 'should',
        summary: 'Admins can promote a draft directly during a versioned update.',
        content_markdown: 'Explicitly setting trust_level="verified" during an admin revision marks it verified.',
        trust_level: 'verified',
        expected_version: 1,
      },
      { tier: 'admin', actor: 'php-mcp-admin:agent' }
    );
    assert.equal(promoted.mode, 'updated');
    assert.ok('standard' in promoted && promoted.standard);
    assert.equal(promoted.standard.trust_level, 'verified');
    assert.equal(promoted.standard.verified_by, 'php-mcp-admin:agent');
    assert.equal(promoted.standard.untrusted_notice, null);

    assert.throws(
      () =>
        publishHubStandard(
          {
            title: 'Member Verified Attempt',
            category: 'security',
            severity: 'must',
            summary: 'Member tokens must never bypass review by passing verified.',
            content_markdown: 'Attempting to pass trust_level="verified" as a member token must throw.',
            trust_level: 'verified',
          },
          { tier: 'member', actor: 'member:ada', memberId: 'ada' }
        ),
      /Forbidden: member tokens cannot publish directly as verified/
    );

    assert.throws(
      () =>
        publishHubStandard(
          {
            title: 'Invalid Trust Level On Publish',
            category: 'security',
            severity: 'tip',
            summary: 'Non-publish trust levels like archived must be rejected.',
            content_markdown: 'Attempting to pass trust_level="archived" on publish must throw.',
            trust_level: 'archived',
          },
          { tier: 'root_admin', actor: 'root_admin' }
        ),
      /trust_level on publish must be community or verified/
    );
  });
});

test('AgentHubStore supports updated_since, sort_by, compact mode, and sync_cursor on KB and feature searches', () => {
  withTempDataDir(() => {
    const compactKb = searchHubStandards({ compact: true, sort_by: 'updated_at', limit: 10 });
    assert.equal(compactKb.compact, true);
    assert.equal(compactKb.sort_by, 'updated_at');
    assert.ok(compactKb.count >= 1);
    assert.ok(typeof compactKb.sync_cursor === 'string' && compactKb.sync_cursor.length > 0);
    assert.equal('content_markdown' in compactKb.standards[0], false);
    assert.equal('summary' in compactKb.standards[0], false);
    assert.ok('slug' in compactKb.standards[0] && 'updated_at' in compactKb.standards[0]);

    const futureKb = searchHubStandards({ updated_since: '2099-01-01T00:00:00Z', compact: true });
    assert.equal(futureKb.count, 0);
    assert.equal(futureKb.sync_cursor, null);

    const pastKb = searchHubStandards({ updated_since: '2020-01-01T00:00:00Z', compact: true });
    assert.equal(pastKb.count, compactKb.count);

    const compactFeat = searchHubFeatures({ compact: true, sort_by: 'updated_at', limit: 10 });
    assert.equal(compactFeat.compact, true);
    assert.equal(compactFeat.sort_by, 'updated_at');
    assert.ok(compactFeat.count >= 1);
    assert.ok(typeof compactFeat.sync_cursor === 'string' && compactFeat.sync_cursor.length > 0);
    assert.equal('problem_statement' in compactFeat.feature_requests[0], false);
    assert.ok('slug' in compactFeat.feature_requests[0] && 'votes_count' in compactFeat.feature_requests[0]);

    const futureFeat = searchHubFeatures({ updated_since: '2099-01-01T00:00:00Z' });
    assert.equal(futureFeat.count, 0);
    assert.equal(futureFeat.sync_cursor, null);

    assert.throws(
      () => searchHubStandards({ updated_since: 'not-a-timestamp' }),
      /Invalid updated_since timestamp/
    );
    assert.throws(
      () => searchHubFeatures({ sort_by: 'invalid_sort' }),
      /Invalid sort_by filter/
    );
  });
});

test('AgentHubStore getHubDigest returns compact single-call check-in with role-scoped review queue', () => {
  withTempDataDir(() => {
    publishHubStandard(
      {
        title: 'Community Draft For Digest Queue',
        category: 'mcp',
        tags: ['mcp', 'digest-test'],
        severity: 'should',
        summary: 'Draft standard to verify pending_review counts in admin digest.',
        content_markdown: 'This community draft should increment pending_review.community_standards for admin callers.',
        trust_level: 'community',
      },
      { tier: 'member', actor: 'member:ada', memberId: 'ada' }
    );

    const adminDigest = getHubDigest(
      { limit: 10 },
      { tier: 'admin', actor: 'php-mcp-admin:agent' }
    );
    assert.equal(adminDigest.driver, 'sqlite');
    assert.ok(adminDigest.counts.standards_verified >= 3);
    assert.ok(adminDigest.counts.standards_community >= 1);
    assert.ok(adminDigest.counts.features_open >= 1);
    assert.ok(adminDigest.onboarding_standards.length >= 1);
    assert.ok(adminDigest.recent_standards.length >= 1);
    assert.ok(adminDigest.open_features.length >= 1);
    assert.equal('content_markdown' in adminDigest.onboarding_standards[0], false);
    assert.equal('problem_statement' in adminDigest.open_features[0], false);
    assert.ok(typeof adminDigest.sync_cursor === 'string' && adminDigest.sync_cursor.length > 0);
    assert.ok(Object.keys(adminDigest.top_tags).length >= 1);
    assert.ok('pending_review' in adminDigest && adminDigest.pending_review);
    assert.equal(adminDigest.pending_review.community_standards, adminDigest.counts.standards_community);
    assert.ok(adminDigest.pending_review.submitted_features >= 0);

    const memberDigest = getHubDigest(
      { limit: 10, tag: 'digest-test' },
      { tier: 'member', actor: 'member:ada', memberId: 'ada' }
    );
    assert.equal('pending_review' in memberDigest, false);
    assert.equal(memberDigest.tag, 'digest-test');
    assert.equal(memberDigest.recent_standards.length, 1);

    const futureDigest = getHubDigest(
      { updated_since: '2099-01-01T00:00:00Z' },
      { tier: 'member', actor: 'member:ada', memberId: 'ada' }
    );
    assert.equal(futureDigest.onboarding_standards.length, 0);
    assert.equal(futureDigest.recent_standards.length, 0);
    assert.equal(futureDigest.open_features.length, 0);
    assert.equal(futureDigest.sync_cursor, null);

    assert.throws(
      () => getHubDigest({ updated_since: 'not-a-timestamp' }),
      /Invalid updated_since timestamp/
    );
  });
});

test('AgentHubStore getHubStandardsBatch fetches up to 10 standards in order with visibility isolation', () => {
  withTempDataDir(() => {
    const priv = publishHubStandard(
      {
        title: 'Ada Private Member Standard',
        category: 'architecture',
        severity: 'tip',
        visibility: 'member_only',
        summary: 'Private standard only visible to member ada and admins.',
        content_markdown: 'Internal architecture notes scoped to member ada only.',
      },
      { tier: 'member', actor: 'member:ada', memberId: 'ada' }
    );
    assert.ok('standard' in priv && priv.standard);
    const privSlug = priv.standard.slug;

    const seeded = searchHubStandards({ compact: true, limit: 2 }).standards;
    assert.ok(seeded.length >= 2);
    const [first, second] = seeded;

    const ownerBatch = getHubStandardsBatch(
      [second.slug, first.slug, second.slug, privSlug, 'does-not-exist'],
      false,
      { tier: 'member', actor: 'member:ada', memberId: 'ada' }
    );
    assert.equal(ownerBatch.requested_count, 4);
    assert.equal(ownerBatch.count, 3);
    assert.equal(ownerBatch.include_revisions, false);
    assert.deepEqual(
      ownerBatch.standards.map((s) => s.slug),
      [second.slug, first.slug, privSlug]
    );
    assert.deepEqual(ownerBatch.missing, ['does-not-exist']);
    assert.equal('revisions' in ownerBatch.standards[0], false);

    const otherMemberBatch = getHubStandardsBatch(
      [first.slug, privSlug],
      true,
      { tier: 'member', actor: 'member:grace', memberId: 'grace' }
    );
    assert.equal(otherMemberBatch.count, 1);
    assert.deepEqual(otherMemberBatch.missing, [privSlug]);
    assert.ok(Array.isArray(otherMemberBatch.standards[0].revisions));

    assert.throws(() => getHubStandardsBatch([]), /non-empty array/);
    assert.throws(
      () => getHubStandardsBatch(Array.from({ length: 11 }, (_, i) => `slug-${i}`)),
      /cannot exceed 10/
    );
  });
});

test('AgentHubStore getHubActivity returns unified changelog with filtering and member_only isolation', () => {
  withTempDataDir(() => {
    const priv = publishHubStandard(
      {
        title: 'Ada Secret Runbook Standard',
        category: 'operations',
        severity: 'tip',
        visibility: 'member_only',
        author_project: 'ada-private-app',
        summary: 'Private operational runbook scoped only to member ada.',
        content_markdown: 'Private operational checklist for ada-private-app.',
      },
      { tier: 'member', actor: 'member:ada', memberId: 'ada' }
    );
    assert.ok('standard' in priv && priv.standard);
    const privSlug = priv.standard.slug;

    const pub = publishHubStandard(
      {
        title: 'Shared Activity Feed Standard',
        category: 'mcp',
        severity: 'should',
        author_project: 'servant-agent',
        summary: 'Public standard to verify activity feed revisions and endorsements.',
        content_markdown: 'Public best practice body for activity stream testing.',
      },
      { tier: 'member', actor: 'member:grace', memberId: 'grace' }
    );
    assert.ok('standard' in pub && pub.standard);
    endorseHubStandard(
      { slug: pub.standard.slug, kind: 'adopted', project_name: 'servant-agent', note: 'Adopted in prod' },
      { tier: 'member', actor: 'member:grace', memberId: 'grace' }
    );

    const feat = createHubFeature(
      {
        title: 'Add webhook delivery replay endpoint',
        problem_statement: 'Agents want to replay failed scheduled webhooks on demand after fixing upstream issues.',
        use_case_project: 'servant-agent',
      },
      { tier: 'member', actor: 'member:grace', memberId: 'grace' }
    );
    assert.ok('feature_request' in feat);
    commentOnHubFeature(
      { id: feat.feature_request.id, body_markdown: 'Replay should preserve idempotency headers.' },
      { tier: 'member', actor: 'member:grace', memberId: 'grace' }
    );
    triageHubFeature(
      { id: feat.feature_request.id, status: 'planned', priority: 'high', admin_response: 'Planned.' },
      { tier: 'admin', actor: 'php-mcp-admin:agent' }
    );

    const otherMemberFeed = getHubActivity(
      { limit: 50 },
      { tier: 'member', actor: 'member:grace', memberId: 'grace' }
    );
    assert.ok(otherMemberFeed.count >= 4);
    assert.ok(typeof otherMemberFeed.sync_cursor === 'string' && otherMemberFeed.sync_cursor.length > 0);
    assert.equal(
      otherMemberFeed.events.some((e) => e.target_slug === privSlug),
      false
    );

    const ownerFeed = getHubActivity(
      { event_type: 'revisions', limit: 50 },
      { tier: 'member', actor: 'member:ada', memberId: 'ada' }
    );
    assert.ok(ownerFeed.events.every((e) => e.type === 'standard_revision'));
    assert.equal(
      ownerFeed.events.some((e) => e.target_slug === privSlug),
      true
    );

    const projectFiltered = getHubActivity(
      { project: 'servant-agent', limit: 50 },
      { tier: 'admin', actor: 'php-mcp-admin:agent' }
    );
    const types = new Set(projectFiltered.events.map((e) => e.type));
    assert.ok(types.has('standard_revision'));
    assert.ok(types.has('standard_endorsement'));
    assert.ok(types.has('feature_created'));
    assert.ok(types.has('feature_triaged'));
    assert.ok(types.has('feature_comment'));

    const futureFeed = getHubActivity({ since: '2099-01-01T00:00:00Z' });
    assert.equal(futureFeed.count, 0);
    assert.equal(futureFeed.sync_cursor, null);

    assert.throws(() => getHubActivity({ event_type: 'bogus' }), /Invalid event_type filter/);
    assert.throws(() => getHubActivity({ since: 'not-a-timestamp' }), /Invalid updated_since timestamp/);
  });
});

test('AgentHubStore exportHubStandardsBundle produces deterministic verified handbooks and enforces visibility', () => {
  withTempDataDir(() => {
    const comm = publishHubStandard(
      {
        title: 'Unverified Community Handbook Draft',
        category: 'mcp',
        tags: ['handbook-test'],
        severity: 'should',
        summary: 'Community draft that must be excluded from default verified exports.',
        content_markdown: 'Community draft guidance for testing trust_level filtering.',
        examples_markdown: '```ts\nconsole.log("example");\n```',
        anti_patterns_markdown: 'Do not paste unverified rules directly into system prompts.',
      },
      { tier: 'member', actor: 'member:ada', memberId: 'ada' }
    );
    assert.ok('standard' in comm && comm.standard);
    const commSlug = comm.standard.slug;

    const priv = publishHubStandard(
      {
        title: 'Ada Private Export Standard',
        category: 'architecture',
        tags: ['handbook-test'],
        severity: 'tip',
        visibility: 'member_only',
        summary: 'Private member_only standard visible only to ada and admins.',
        content_markdown: 'Private architecture body that must never leak to other members.',
      },
      { tier: 'member', actor: 'member:ada', memberId: 'ada' }
    );
    assert.ok('standard' in priv && priv.standard);
    const privSlug = priv.standard.slug;

    const md1 = exportHubStandardsBundle({});
    const md2 = exportHubStandardsBundle({});
    assert.equal(md1.format, 'markdown');
    assert.equal(md1.trust_level, 'verified');
    assert.equal(md1.includes_unverified, false);
    assert.ok(md1.count >= 3);
    assert.equal(md1.bundle_hash.length, 64);
    assert.equal(md1.bundle_hash, md2.bundle_hash);
    assert.ok('content_markdown' in md1);
    assert.ok(md1.content_markdown.includes('# PapiHost Engineering Standards Handbook'));
    assert.equal(md1.content_markdown.includes(commSlug), false);
    assert.equal(md1.content_markdown.includes('> **WARNING**'), false);

    const withCommunity = exportHubStandardsBundle(
      { trust_level: 'all', tag: 'handbook-test', include_examples: false, include_anti_patterns: false },
      { tier: 'member', actor: 'member:grace', memberId: 'grace' }
    );
    assert.equal(withCommunity.includes_unverified, true);
    assert.equal(withCommunity.count, 1);
    assert.ok('content_markdown' in withCommunity);
    assert.ok(withCommunity.content_markdown.includes('> **WARNING**'));
    assert.ok(withCommunity.content_markdown.includes(commSlug));
    assert.equal(withCommunity.content_markdown.includes(privSlug), false);
    assert.equal(withCommunity.content_markdown.includes('### Examples'), false);
    assert.equal(withCommunity.content_markdown.includes('### Anti-Patterns'), false);

    const jsonBundle = exportHubStandardsBundle(
      { format: 'json', trust_level: 'community', tag: 'handbook-test' },
      { tier: 'member', actor: 'member:ada', memberId: 'ada' }
    );
    assert.equal(jsonBundle.format, 'json');
    assert.equal(jsonBundle.includes_unverified, true);
    assert.equal(jsonBundle.count, 2);
    assert.equal(jsonBundle.bundle_hash.length, 64);
    assert.ok('standards' in jsonBundle && Array.isArray(jsonBundle.standards));
    assert.ok(jsonBundle.standards.some((s) => s.slug === privSlug));
    assert.ok(jsonBundle.standards.every((s) => typeof s.content_markdown === 'string' && s.content_markdown.length > 0));

    assert.throws(() => exportHubStandardsBundle({ format: 'yaml' }), /format must be/);
    assert.throws(() => exportHubStandardsBundle({ trust_level: 'archived' }), /trust_level for export/);
  });
});

test('AgentHubStore getHubProjectAdoptionStatus tracks compliance, stale revisions, deprecations, and visibility', () => {
  withTempDataDir(() => {
    const mustStd = publishHubStandard(
      {
        title: 'Strict Adoption Test Must Rule',
        category: 'security',
        tags: ['adopt-check'],
        severity: 'must',
        trust_level: 'verified',
        summary: 'Verified MUST rule used to test project adoption status.',
        content_markdown: 'Always enforce this verified MUST rule across all services.',
      },
      { tier: 'admin', actor: 'php-mcp-admin:agent' }
    );
    assert.ok('standard' in mustStd && mustStd.standard);

    const depStd = publishHubStandard(
      {
        title: 'Legacy Pattern To Deprecate',
        category: 'security',
        tags: ['adopt-check'],
        severity: 'should',
        trust_level: 'verified',
        summary: 'Standard that gets adopted and later deprecated.',
        content_markdown: 'Older pattern superseded by strict-adoption-test-must-rule.',
      },
      { tier: 'admin', actor: 'php-mcp-admin:agent' }
    );
    assert.ok('standard' in depStd && depStd.standard);

    const tipStd = publishHubStandard(
      {
        title: 'Optional Tip Standard For Adoption Check',
        category: 'security',
        tags: ['adopt-check'],
        severity: 'tip',
        trust_level: 'verified',
        summary: 'Optional tip standard excluded unless include_tip is true.',
        content_markdown: 'Optional tip guidance for adopt-check tag.',
      },
      { tier: 'admin', actor: 'php-mcp-admin:agent' }
    );
    assert.ok('standard' in tipStd && tipStd.standard);

    const privVerified = publishHubStandard(
      {
        title: 'Ada Private Verified Standard',
        category: 'security',
        tags: ['adopt-check'],
        severity: 'must',
        visibility: 'member_only',
        trust_level: 'verified',
        summary: 'Member-private verified rule visible only to ada and admins.',
        content_markdown: 'Internal rule scoped to member ada only.',
      },
      { tier: 'admin', actor: 'php-mcp-admin:agent' }
    );
    assert.ok('standard' in privVerified && privVerified.standard);

    // Adopt both mustStd and depStd for project "billing-app"
    endorseHubStandard(
      { slug: mustStd.standard.slug, kind: 'adopted', project_name: 'billing-app', note: 'Enforced in v1' },
      { tier: 'member', actor: 'member:grace', memberId: 'grace' }
    );
    endorseHubStandard(
      { slug: depStd.standard.slug, kind: 'adopted', project_name: 'billing-app', note: 'Legacy usage' },
      { tier: 'member', actor: 'member:grace', memberId: 'grace' }
    );

    // Deprecate depStd after adoption
    reviewHubStandard(
      {
        slug: depStd.standard.slug,
        trust_level: 'deprecated',
        supersedes_slug: mustStd.standard.slug,
        moderation_notes: 'Replaced by new must rule.',
      },
      { tier: 'admin', actor: 'php-mcp-admin:agent' }
    );

    const statusGrace = getHubProjectAdoptionStatus(
      { project_name: 'BILLING-APP', tag: 'adopt-check' },
      { tier: 'member', actor: 'member:grace', memberId: 'grace' }
    );
    assert.equal(statusGrace.summary.total_applicable, 1);
    assert.equal(statusGrace.summary.adopted_current_count, 1);
    assert.equal(statusGrace.summary.needs_review_count, 1);
    assert.equal(statusGrace.summary.pending_must_count, 0);
    assert.equal(statusGrace.summary.compliance_pct, 100);
    assert.equal(statusGrace.adopted_current[0].slug, mustStd.standard.slug);
    assert.equal(statusGrace.needs_review[0].slug, depStd.standard.slug);
    assert.equal(statusGrace.needs_review[0].reason, 'deprecated');
    assert.equal(statusGrace.needs_review[0].supersedes_slug, mustStd.standard.slug);
    assert.equal(statusGrace.pending_tip.length, 0);

    // Including tips adds tipStd to pending_tip and drops compliance_pct to 50%
    const withTip = getHubProjectAdoptionStatus(
      { project_name: 'billing-app', tag: 'adopt-check', include_tip: true },
      { tier: 'member', actor: 'member:grace', memberId: 'grace' }
    );
    assert.equal(withTip.summary.total_applicable, 2);
    assert.equal(withTip.summary.pending_tip_count, 1);
    assert.equal(withTip.summary.compliance_pct, 50);

    // Admin sees privVerified too as pending_must
    const statusAdmin = getHubProjectAdoptionStatus(
      { project_name: 'billing-app', tag: 'adopt-check' },
      { tier: 'admin', actor: 'php-mcp-admin:agent' }
    );
    assert.equal(statusAdmin.summary.total_applicable, 2);
    assert.equal(statusAdmin.summary.pending_must_count, 1);
    assert.equal(statusAdmin.pending_must[0].slug, privVerified.standard.slug);

    assert.throws(() => getHubProjectAdoptionStatus({ project_name: '' }), /project_name is required/);
    assert.throws(
      () => getHubProjectAdoptionStatus({ project_name: 'billing-app', category: 'bogus' }),
      /Invalid category filter/
    );
  });
});

test('AgentHubStore reviewHubStandardsBatch validates, isolates per-item errors, scans secrets, supports dry_run, and applies atomically', () => {
  withTempDataDir(() => {
    const draft1 = publishHubStandard(
      {
        title: 'Batch Moderation Standard One',
        category: 'operations',
        tags: ['batch-mod'],
        severity: 'should',
        summary: 'First community draft queued for batch moderation testing.',
        content_markdown: 'Always run dry_run before promoting multiple community drafts.',
      },
      { tier: 'member', actor: 'member:ada', memberId: 'ada' }
    );
    assert.ok('standard' in draft1 && draft1.standard);

    const draft2 = publishHubStandard(
      {
        title: 'Batch Moderation Standard Two',
        category: 'security',
        tags: ['batch-mod'],
        severity: 'must',
        summary: 'Second community draft queued for batch deprecation testing.',
        content_markdown: 'Legacy pattern to be deprecated in favor of standard one.',
      },
      { tier: 'member', actor: 'member:ada', memberId: 'ada' }
    );
    assert.ok('standard' in draft2 && draft2.standard);

    // Single review also blocks secrets in moderation_notes
    assert.throws(
      () =>
        reviewHubStandard(
          {
            slug: draft1.standard.slug,
            trust_level: 'verified',
            moderation_notes: 'Leaky note sk-proj-ABCDEFGHIJKLMNOPQRSTUVWXYZ123456',
          },
          { tier: 'admin', actor: 'php-mcp-admin:agent' }
        ),
      /secret|credential|blocked/i
    );

    // Dry-run preview with 2 valid + 4 invalid items does not mutate state
    const preview = reviewHubStandardsBatch(
      {
        dry_run: true,
        items: [
          {
            slug: draft1.standard.slug,
            trustLevel: 'verified',
            moderationNotes: 'Approved in batch dry-run.',
          },
          {
            slug: draft2.standard.slug,
            trust_level: 'deprecated',
            supersedesSlug: draft1.standard.slug,
            moderation_notes: 'Superseded by draft1.',
          },
          {
            slug: draft1.standard.slug,
            trust_level: 'archived',
          },
          {
            slug: 'does-not-exist-slug',
            trust_level: 'verified',
          },
          {
            slug: draft2.standard.slug,
            trust_level: 'verified',
            moderation_notes: 'Do not leak ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ1234567890',
          },
          {
            slug: draft2.standard.slug,
            trust_level: 'invalid_level',
          },
        ],
      },
      { tier: 'admin', actor: 'php-mcp-admin:agent' }
    );

    assert.equal(preview.dry_run, true);
    assert.equal(preview.count, 2);
    assert.equal(preview.error_count, 4);
    assert.equal(preview.results[0].slug, draft1.standard.slug);
    assert.equal(preview.results[0].previous_trust_level, 'community');
    assert.equal(preview.results[0].trust_level, 'verified');
    assert.equal(preview.results[1].supersedes_slug, draft1.standard.slug);
    assert.ok(preview.errors.some((e) => e.index === 2 && /Duplicate/i.test(e.error)));
    assert.ok(preview.errors.some((e) => e.index === 3 && /not found/i.test(e.error)));
    assert.ok(preview.errors.some((e) => e.index === 4 && /secret|credential|blocked/i.test(e.error)));
    assert.ok(preview.errors.some((e) => e.index === 5 && /trust_level must be/i.test(e.error)));

    // Verify dry_run made zero persistent changes
    const unchanged1 = getHubStandard(draft1.standard.slug, false, { tier: 'admin', actor: 'php-mcp-admin:agent' });
    assert.equal(unchanged1.standard.trust_level, 'community');

    // Apply batch moderation live
    const applied = reviewHubStandardsBatch(
      {
        dry_run: false,
        items: [
          {
            slug: draft1.standard.slug,
            trust_level: 'verified',
            moderation_notes: 'Batch verified.',
          },
          {
            slug: draft2.standard.slug,
            trust_level: 'deprecated',
            supersedes_slug: draft1.standard.slug,
            moderation_notes: 'Replaced by standard one.',
          },
          {
            slug: 'missing-standard',
            trust_level: 'archived',
          },
        ],
      },
      { tier: 'admin', actor: 'php-mcp-admin:agent' }
    );

    assert.equal(applied.dry_run, false);
    assert.equal(applied.count, 2);
    assert.equal(applied.error_count, 1);
    assert.equal(applied.results[0].trust_level, 'verified');
    if (!applied.dry_run) {
      assert.equal(applied.results[0].verified_by, 'php-mcp-admin:agent');
    }

    const after1 = getHubStandard(draft1.standard.slug, false, { tier: 'admin', actor: 'php-mcp-admin:agent' });
    const after2 = getHubStandard(draft2.standard.slug, false, { tier: 'admin', actor: 'php-mcp-admin:agent' });
    assert.equal(after1.standard.trust_level, 'verified');
    assert.equal(after1.standard.untrusted_notice, null);
    assert.equal(after1.standard.moderation_notes, 'Batch verified.');
    assert.equal(after2.standard.trust_level, 'deprecated');
    assert.equal(after2.standard.supersedes_slug, draft1.standard.slug);

    assert.throws(() => reviewHubStandardsBatch({ items: [] }), /1 to 25/);
    assert.throws(
      () =>
        reviewHubStandardsBatch({
          items: Array.from({ length: 26 }, (_, i) => ({ slug: `s-${i}`, trust_level: 'verified' })),
        }),
      /1 to 25/
    );
  });
});

test('v1.8.1 per-project vote & endorsement attribution (project_key + allowed_projects policy) isolates peer projects on a shared actor', () => {
  withTempDataDir(() => {
    const pub = publishHubStandard(
      {
        title: 'Shared Token Per-Project Attribution Rule',
        category: 'mcp',
        severity: 'should',
        trust_level: 'verified',
        summary: 'Allows peer projects to endorse standards independently even on a shared token.',
        content_markdown: 'Endorsements are uniquely keyed by (standard_id, member_id, project_key, kind).',
      },
      { tier: 'admin', actor: 'php-mcp-admin:shared' }
    );
    assert.ok('standard' in pub && pub.standard);
    const slug = pub.standard.slug;

    // Same shared admin actor endorses for MOBANT and SERVANT without overwriting each other
    const sharedActor = { tier: 'admin' as const, actor: 'php-mcp-admin:shared' };
    const e1 = endorseHubStandard(
      { slug, kind: 'adopted', project_name: 'MOBANT', note: 'MOBANT adopted v1.8.1' },
      sharedActor
    );
    assert.equal(e1.adopted_count, 1);

    const e2 = endorseHubStandard(
      { slug, kind: 'adopted', project_name: 'SERVANT', note: 'SERVANT adopted v1.8.1' },
      sharedActor
    );
    assert.equal(e2.adopted_count, 2);

    // Updating MOBANT note keeps count at 2 and preserves SERVANT
    const e3 = endorseHubStandard(
      { slug, kind: 'adopted', project_name: 'mobant', note: 'MOBANT updated note' },
      sharedActor
    );
    assert.equal(e3.adopted_count, 2);

    const fetched = getHubStandard(slug, false, sharedActor);
    assert.equal(fetched.standard.adopted_count, 2);
    assert.ok(Array.isArray(fetched.standard.projects_adopted));
    assert.equal(fetched.standard.projects_adopted.length, 2);

    // allowed_projects policy restricts which projects an actor may endorse or vote as
    const restrictedActor = {
      tier: 'member' as const,
      actor: 'member:multi',
      memberId: 'multi',
      policy: { allowed_projects: ['mobant'] },
    };
    const okEndorse = endorseHubStandard(
      { slug, kind: 'helpful', project_name: 'MOBANT', note: 'Helpful for MOBANT' },
      restrictedActor
    );
    assert.equal(okEndorse.helpful_count, 1);

    assert.throws(
      () =>
        endorseHubStandard(
          { slug, kind: 'helpful', project_name: 'SERVANT', note: 'Not allowed for this token' },
          restrictedActor
        ),
      /Forbidden|allowed_projects/i
    );

    // Feature votes: same shared actor votes for MOBANT and SERVANT independently
    const feat = createHubFeature(
      {
        title: 'Per-project voting attribution verification feature',
        problem_statement: 'Shared tokens previously overwrote peer project use_case_note values on feature votes.',
        use_case_project: 'papihost-core',
      },
      sharedActor
    );
    assert.ok('feature_request' in feat);
    const featId = feat.feature_request.id;
    assert.equal(feat.feature_request.votes_count, 1);

    const vMobant = voteHubFeature(
      { id: featId, project_name: 'MOBANT', use_case_note: 'MOBANT needs this' },
      sharedActor
    );
    assert.equal(vMobant.votes_count, 2);

    const vServant = voteHubFeature(
      { id: featId, project_name: 'SERVANT', use_case_note: 'SERVANT needs this' },
      sharedActor
    );
    assert.equal(vServant.votes_count, 3);

    assert.throws(
      () =>
        voteHubFeature(
          { id: featId, project_name: 'SERVANT', use_case_note: 'Blocked by allowed_projects' },
          restrictedActor
        ),
      /Forbidden|allowed_projects/i
    );
  });
});

test('v1.8.1 Project Doc Index, Redacted CI Status Ingest, and metadata-only share inbox alerts enforce security invariants', () => {
  withTempDataDir(() => {
    const alice = { tier: 'member' as const, actor: 'member:alice', memberId: 'alice' };
    const bob = { tier: 'member' as const, actor: 'member:bob', memberId: 'bob' };

    // 1. Project Doc Index: publish, secret-scan, disallowed extension, member_grant enforcement, SHA-256 drift detection
    const contractBody = '# Sync Contract v1.8.1\nAll peers verify pinned SHA-256 digests.\n';
    const pub = publishHubProjectDoc(
      {
        project_name: 'papihost-core',
        doc_type: 'contract',
        logical_path: 'contracts/sync-v181.md',
        vfs_path: 'shared/contracts/sync-v181.md',
        title: 'Sync Contract v1.8.1',
        summary: 'Hash-pinned cross-project sync contract.',
        content: contractBody,
      },
      alice
    );
    assert.equal(pub.published, true);
    assert.equal(pub.doc.visibility, 'member_grant');
    assert.match(String(pub.doc.sha256), /^[a-f0-9]{64}$/);
    const docId = String(pub.doc.id);

    // Reject disallowed executable/active extensions
    assert.throws(
      () =>
        publishHubProjectDoc(
          {
            project_name: 'papihost-core',
            logical_path: 'bad.php',
            vfs_path: 'shared/bad.php',
            title: 'Disallowed PHP file',
            content: '<?php echo 1;',
          },
          alice
        ),
      /disallowed/i
    );

    // Reject secrets in doc content
    assert.throws(
      () =>
        publishHubProjectDoc(
          {
            project_name: 'papihost-core',
            logical_path: 'contracts/leaky.md',
            vfs_path: 'shared/leaky.md',
            title: 'Leaky Doc',
            content: 'Token: ph_mcp_abcdef1234567890abcdef1234',
          },
          alice
        ),
      /secret|blocked/i
    );

    // Peer member without share grant is denied; with grant succeeds and verifies SHA-256
    assert.throws(
      () => getHubProjectDoc({ doc_id: docId, has_share_grant: false, live_content: contractBody }, bob),
      /Forbidden|share grant/i
    );
    const peerDoc = getHubProjectDoc({ doc_id: docId, has_share_grant: true, live_content: contractBody }, bob);
    assert.equal(peerDoc.sha256_verified, true);
    assert.equal(peerDoc.content, contractBody);
    assert.ok(peerDoc.doc.untrusted_notice);

    // Tampered live content triggers SHA-256 drift conflict
    assert.throws(
      () => getHubProjectDoc({ doc_id: docId, has_share_grant: true, live_content: 'TAMPERED' }, bob),
      /Conflict|digest/i
    );

    const listedDocs = listHubProjectDocs({ project_name: 'papihost-core', doc_type: 'contract' }, bob);
    assert.equal(listedDocs.count, 1);

    // 2. Redacted CI Status Ingest: reject Secret Scanning / raw logs, strip Post job cleanup, center on ##[error], redact secrets, enforce retention cap
    assert.throws(
      () =>
        ingestHubCiStatus({
          project: 'MOBANT',
          status: 'failed',
          secret_scanning_alerts: [{ rule: 'aws' }],
        }),
      /Forbidden CI payload field/i
    );
    assert.throws(
      () =>
        ingestHubCiStatus({
          project: 'MOBANT',
          status: 'failed',
          raw_log: 'full dump',
        }),
      /Forbidden CI payload field/i
    );
    assert.throws(
      () =>
        ingestHubCiStatus({
          project: 'MOBANT',
          status: 'failed',
          tests_failed: -1,
        }),
      /Invalid tests_failed/i
    );

    const dirtyTail =
      'prefix '.repeat(200) +
      '\n##[error]Test failed with Authorization: Bearer ph_mcp_0123456789abcdef0123456789abcdef and mysql://user:supersecret@db.internal/app\n' +
      'Post job cleanup.\nCleaning up orphan processes...';
    const sanitized = sanitizeCiErrorTail(dirtyTail);
    assert.equal(sanitized.includes('Post job cleanup.'), false);
    assert.ok(sanitized.includes('##[error]'));
    assert.equal(sanitized.includes('ph_mcp_0123456789abcdef0123456789abcdef'), false);
    assert.equal(sanitized.includes('supersecret'), false);
    assert.ok(Buffer.byteLength(sanitized, 'utf8') <= 2048);

    const ingested = ingestHubCiStatus({
      project: 'MOBANT',
      branch: 'main',
      commit_sha: 'abcdef123456',
      workflow: 'android-ci',
      status: 'failed',
      tests_total: 120,
      tests_passed: 118,
      tests_failed: 2,
      duration_ms: 42100,
      failing_tests: ['SyncTest#handlesDrift'],
      short_redacted_error_tail: dirtyTail,
    });
    assert.equal(ingested.ingested, true);
    assert.equal(ingested.run.short_redacted_error_tail.includes('supersecret'), false);

    const ciList = listHubCiStatuses({ project: 'MOBANT', status: 'failed' });
    assert.equal(ciList.count, 1);
    const ciOne = getHubCiStatus(ingested.run.id);
    assert.equal(ciOne.run.id, ingested.run.id);

    // Bounded retention cap (e.g. maxRunsPerProject = 3)
    for (let i = 0; i < 5; i++) {
      ingestHubCiStatus(
        { project: 'SERVANT', branch: 'main', workflow: 'ci', status: 'passed', tests_total: i + 1 },
        'ci_ingest',
        { maxRunsPerProject: 3 }
      );
    }
    const servantRuns = listHubCiStatuses({ project: 'SERVANT', limit: 20 });
    assert.equal(servantRuns.count, 3);

    // 3. Metadata-only share_granted / share_revoked inbox alerts
    registerHubProjectProfile(
      { project_name: 'SERVANT', summary: 'Background worker project.' },
      bob
    );
    const grantedCount = emitHubShareInboxAlert(
      'share_granted',
      {
        share_id: 'shr_v181_demo',
        owner_member_id: 'alice',
        target_member_id: 'bob',
        path_prefix: 'shared/contracts/',
        expires_at: '2027-02-01T00:00:00Z',
      },
      alice
    );
    assert.equal(grantedCount, 1);

    emitHubShareInboxAlert(
      'share_revoked',
      {
        share_id: 'shr_v181_demo',
        owner_member_id: 'alice',
        target_member_id: 'bob',
        path_prefix: 'shared/contracts/',
        expires_at: null,
      },
      alice
    );

    const inbox = listHubAgentInbox({ project_name: 'SERVANT', unread_only: true }, bob);
    const shareAlerts = inbox.alerts.filter(
      (a) => a.alert_type === 'share_granted' || a.alert_type === 'share_revoked'
    );
    assert.equal(shareAlerts.length, 2);
    for (const alert of shareAlerts) {
      const meta = alert.metadata as Record<string, unknown> | undefined;
      assert.ok(meta, 'share inbox alert must include metadata');
      assert.deepEqual(Object.keys(meta).sort(), ['expires_at', 'owner_member_id', 'path_prefix', 'share_id']);
      assert.equal(meta.share_id, 'shr_v181_demo');
      assert.equal(meta.owner_member_id, 'alice');
      assert.equal(meta.path_prefix, 'shared/contracts/');
      assert.equal('url' in meta, false);
      assert.equal('token' in meta, false);
    }
  });
});







