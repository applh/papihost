<?php
declare(strict_types=1);

/**
 * PHP 8.1+ test suite for AgentHubManager (Best Practices & Feature Requests Hub).
 * Run: php php-src/tests/agent_hub_test.php
 */

require_once __DIR__ . '/../bootstrap.php';

use PapiHost\AgentHubManager;
use PapiHost\MariaDbManager;
use PapiHost\Security;

function assertTrue(bool $cond, string $msg): void
{
    if (!$cond) {
        fwrite(STDERR, "FAIL: {$msg}\n");
        exit(1);
    }
}

$tmpDir = sys_get_temp_dir() . '/papihost_hub_test_' . bin2hex(random_bytes(4));
mkdir($tmpDir . '/data', 0750, true);
mkdir($tmpDir . '/backups', 0750, true);
mkdir($tmpDir . '/site', 0750, true);

$config = [
    'api_key' => 'test_api_key_123456',
    'hmac_secret' => str_repeat('a', 64),
    'site_root' => $tmpDir . '/site',
    'data_dir' => $tmpDir . '/data',
    'backup_dir' => $tmpDir . '/backups',
    'read_only' => false,
    'hub' => [
        'enabled' => true,
        'storage_driver' => 'sqlite',
        'sqlite_path' => $tmpDir . '/data/hub.sqlite',
        'table_prefix' => 'hub_',
        'require_approval' => false,
        'allow_collaborative_edits' => true,
    ],
];

$security = new Security($config);
$mariadb = new MariaDbManager($security, $config);
$hub = new AgentHubManager($security, $config, $mariadb);

// 1. Storage status defaults to SQLite
$status = $hub->getStorageStatus();
assertTrue($status['driver'] === 'sqlite', 'Default driver should be sqlite');
assertTrue($status['table_prefix'] === 'hub_', 'Default prefix should be hub_');

// 2. Secret scanner rejects tokens in standards
$secretBlocked = false;
try {
    $hub->publishStandard([
        'title' => 'Leaked MCP Token Example',
        'category' => 'security',
        'severity' => 'must',
        'summary' => 'Should be rejected because it embeds a live token.',
        'content_markdown' => 'Use Authorization: Bearer ph_mcp_1234567890abcdefghij123456 to connect.',
    ], ['tier' => 'member', 'actor' => 'member:ada', 'member_id' => 'ada']);
} catch (\InvalidArgumentException $e) {
    $secretBlocked = str_contains($e->getMessage(), 'secret scanner');
}
assertTrue($secretBlocked, 'Secret scanner should reject embedded ph_mcp_ tokens');

// 3. Member publishes a community best practice
$published = $hub->publishStandard([
    'title' => 'Use IONOS-Safe DELETE Journal Mode for SQLite',
    'category' => 'database',
    'tags' => ['sqlite', 'ionos', 'php8'],
    'severity' => 'must',
    'summary' => 'Configure PRAGMA journal_mode=DELETE on NFS shared hosting to avoid WAL lock corruption.',
    'content_markdown' => 'Always open SQLite databases via SqliteConnectionFactory with DELETE journal mode and 5000ms busy_timeout.',
    'author_project' => 'shop-alpha',
], ['tier' => 'member', 'actor' => 'member:ada', 'member_id' => 'ada']);
assertTrue($published['standard']['trust_level'] === 'community', 'Member standard starts as community');
assertTrue($published['standard']['version'] === 1, 'Initial version should be 1');
assertTrue($published['standard']['untrusted_notice'] !== null, 'Community entry includes untrusted_notice');

$slug = $published['standard']['slug'];

// 4. Optimistic locking rejects stale expected_version
$conflictHit = false;
try {
    $hub->publishStandard([
        'slug' => $slug,
        'title' => 'Use IONOS-Safe DELETE Journal Mode for SQLite',
        'category' => 'database',
        'severity' => 'must',
        'summary' => 'Updated summary with wrong version.',
        'content_markdown' => 'Attempting stale update with wrong expected_version.',
        'expected_version' => 99,
    ], ['tier' => 'member', 'actor' => 'member:ada', 'member_id' => 'ada']);
} catch (\RuntimeException $e) {
    $conflictHit = str_contains($e->getMessage(), 'Version conflict');
}
assertTrue($conflictHit, 'Stale expected_version must fail with version conflict');

// 5. Admin verifies standard and onboarding bundle includes it
$verified = $hub->reviewStandard([
    'slug' => $slug,
    'trust_level' => 'verified',
    'moderation_notes' => 'Confirmed on IONOS production hosts.',
], ['tier' => 'root_admin', 'actor' => 'root_admin']);
assertTrue($verified['standard']['trust_level'] === 'verified', 'Admin review promotes to verified');
assertTrue($verified['standard']['untrusted_notice'] === null, 'Verified entry clears untrusted_notice');

$onboarding = $hub->getOnboardingBundle(['tier' => 'member', 'actor' => 'member:grace', 'member_id' => 'grace']);
assertTrue($onboarding['count'] === 1, 'Onboarding bundle returns verified MUST standard');

// 6. Another agent endorses as adopted
$endorsed = $hub->endorseStandard([
    'slug' => $slug,
    'kind' => 'adopted',
    'project_name' => 'billing-beta',
], ['tier' => 'member', 'actor' => 'member:grace', 'member_id' => 'grace']);
assertTrue($endorsed['adopted_count'] === 1, 'Adoption counter increments');

// 7. Feature request creation, vote, comment, and triage
$feat = $hub->createFeatureRequest([
    'title' => 'Support batch VFS upload via single MCP call',
    'problem_statement' => 'Deploying 15 small template files currently requires 15 sequential workspace_vfs_write calls.',
    'proposed_solution' => 'Add papihost_workspace_vfs_write_batch accepting an array of relative paths and contents.',
    'target_area' => 'vfs',
    'priority' => 'high',
    'use_case_project' => 'shop-alpha',
], ['tier' => 'member', 'actor' => 'member:ada', 'member_id' => 'ada']);
$featId = $feat['feature_request']['id'];
assertTrue($feat['feature_request']['votes_count'] === 1, 'Creator auto-votes on feature request');

$voted = $hub->voteFeatureRequest([
    'id' => $featId,
    'project_name' => 'billing-beta',
    'use_case_note' => 'Would speed up invoice template sync by 8x.',
], ['tier' => 'member', 'actor' => 'member:grace', 'member_id' => 'grace']);
assertTrue($voted['votes_count'] === 2, 'Second agent upvote increments count to 2');

$comment = $hub->commentOnFeatureRequest([
    'id' => $featId,
    'body_markdown' => 'Temporary workaround: package templates into a ZIP and call papihost_workspace_vfs_import.',
], ['tier' => 'member', 'actor' => 'member:grace', 'member_id' => 'grace']);
assertTrue(str_starts_with($comment['comment']['id'], 'cmt_'), 'Comment created cleanly');

$triaged = $hub->triageFeatureRequest([
    'id' => $featId,
    'status' => 'planned',
    'priority' => 'high',
    'admin_response' => 'Scheduled for v1.5.0 alongside chunked VFS staging.',
    'workaround_standard_slug' => $slug,
], ['tier' => 'root_admin', 'actor' => 'root_admin']);
assertTrue($triaged['feature_request']['status'] === 'planned', 'Admin triage sets status to planned');

// 8. MariaDB storage switch rejects unregistered alias cleanly
$missingAliasRejected = false;
try {
    $hub->configureStorage([
        'driver' => 'mariadb',
        'mariadb_alias' => 'nonexistent_alias',
    ], 'root_admin');
} catch (\RuntimeException $e) {
    $missingAliasRejected = str_contains($e->getMessage(), 'not registered');
}
assertTrue($missingAliasRejected, 'Configuring unregistered MariaDB alias fails safely');

// 9. Admin can explicitly publish as a 'community' draft while member tokens cannot escalate to 'verified'
$adminDraft = $hub->publishStandard([
    'title' => 'Admin Community Draft Best Practice',
    'category' => 'mcp',
    'severity' => 'should',
    'summary' => 'Admin tokens may explicitly publish a standard as community draft for human review.',
    'content_markdown' => 'Passing trust_level="community" keeps an admin-authored draft out of the verified onboarding bundle until reviewed.',
    'trust_level' => 'community',
    'author_project' => 'SERVANT',
], ['tier' => 'admin', 'actor' => 'php-mcp-admin:agent']);
assertTrue($adminDraft['standard']['trust_level'] === 'community', 'Admin explicit trust_level=community creates a community draft');
assertTrue($adminDraft['standard']['verified_by'] === null, 'Community draft has null verified_by');
assertTrue($adminDraft['standard']['untrusted_notice'] !== null, 'Admin community draft includes untrusted_notice');

$adminPromoted = $hub->publishStandard([
    'slug' => $adminDraft['standard']['slug'],
    'title' => 'Admin Community Draft Best Practice',
    'category' => 'mcp',
    'severity' => 'should',
    'summary' => 'Admin tokens may promote a community draft to verified on revision.',
    'content_markdown' => 'Passing trust_level="verified" during an admin update promotes the standard cleanly.',
    'trust_level' => 'verified',
    'expected_version' => 1,
], ['tier' => 'admin', 'actor' => 'php-mcp-admin:agent']);
assertTrue($adminPromoted['standard']['trust_level'] === 'verified', 'Admin explicit trust_level=verified promotes on update');
assertTrue($adminPromoted['standard']['untrusted_notice'] === null, 'Promoted standard clears untrusted_notice');

$memberEscalationBlocked = false;
try {
    $hub->publishStandard([
        'title' => 'Member Verified Escalation Attempt',
        'category' => 'security',
        'severity' => 'must',
        'summary' => 'Members must never publish directly as verified.',
        'content_markdown' => 'Member token trying to set trust_level=verified should be rejected.',
        'trust_level' => 'verified',
    ], ['tier' => 'member', 'actor' => 'member:ada', 'member_id' => 'ada']);
} catch (\RuntimeException $e) {
    $memberEscalationBlocked = str_contains($e->getMessage(), 'member tokens cannot publish directly as verified');
}
assertTrue($memberEscalationBlocked, 'Member token passing trust_level=verified must be rejected');

// 10. Incremental sync (updated_since, sort_by, compact, sync_cursor) on KB and feature search
$compactKb = $hub->searchStandards([
    'compact' => true,
    'sort_by' => 'updated_at',
    'updated_since' => '2020-01-01T00:00:00Z',
]);
assertTrue($compactKb['compact'] === true, 'KB search returns compact flag');
assertTrue($compactKb['sort_by'] === 'updated_at', 'KB search returns sort_by');
assertTrue($compactKb['count'] >= 1, 'Past updated_since matches existing standards');
assertTrue(is_string($compactKb['sync_cursor']) && $compactKb['sync_cursor'] !== '', 'KB search returns sync_cursor');
assertTrue(!array_key_exists('summary', $compactKb['standards'][0]), 'Compact KB row omits summary');

$futureKb = $hub->searchStandards(['updated_since' => '2099-01-01T00:00:00Z', 'compact' => true]);
assertTrue($futureKb['count'] === 0, 'Future updated_since returns zero standards');
assertTrue($futureKb['sync_cursor'] === null, 'Empty delta search returns null sync_cursor');

$compactFeat = $hub->searchFeatureRequests([
    'compact' => true,
    'sort_by' => 'updated_at',
    'updated_since' => '2020-01-01T00:00:00Z',
]);
assertTrue($compactFeat['compact'] === true, 'Feature search returns compact flag');
assertTrue($compactFeat['count'] >= 1, 'Past updated_since matches existing feature requests');
assertTrue(!array_key_exists('problem_statement', $compactFeat['feature_requests'][0]), 'Compact feature row omits problem_statement');

$badSinceRejected = false;
try {
    $hub->searchStandards(['updated_since' => 'not-a-date']);
} catch (\InvalidArgumentException $e) {
    $badSinceRejected = str_contains($e->getMessage(), 'Invalid updated_since');
}
assertTrue($badSinceRejected, 'Invalid updated_since timestamp must be rejected');

// 11. Single-call Hub Digest check-in
$adminDigest = $hub->getHubDigest(['limit' => 10], ['tier' => 'admin', 'actor' => 'php-mcp-admin:test']);
assertTrue($adminDigest['driver'] === 'sqlite', 'Digest reports active driver');
assertTrue(($adminDigest['counts']['standards_verified'] ?? 0) >= 1, 'Digest counts verified standards');
assertTrue(is_array($adminDigest['onboarding_standards']) && count($adminDigest['onboarding_standards']) >= 1, 'Digest returns compact onboarding standards');
assertTrue(!array_key_exists('content_markdown', $adminDigest['onboarding_standards'][0]), 'Digest onboarding rows are compact');
assertTrue(is_string($adminDigest['sync_cursor']) && $adminDigest['sync_cursor'] !== '', 'Digest returns unified sync_cursor');
assertTrue(isset($adminDigest['pending_review']['community_standards']), 'Admin digest includes pending_review queue');

$memberDigest = $hub->getHubDigest(['limit' => 10], ['tier' => 'member', 'actor' => 'member:ada', 'member_id' => 'ada']);
assertTrue(!array_key_exists('pending_review', $memberDigest), 'Member digest omits admin pending_review queue');

$futureDigest = $hub->getHubDigest(['updated_since' => '2099-01-01T00:00:00Z'], ['tier' => 'member', 'actor' => 'member:ada']);
assertTrue(count($futureDigest['onboarding_standards']) === 0 && count($futureDigest['recent_standards']) === 0 && count($futureDigest['open_features']) === 0, 'Future updated_since returns empty digest sections');
assertTrue($futureDigest['sync_cursor'] === null, 'Empty digest returns null sync_cursor');

// 12. Batch standard retrieval with deduplication, ordering, and visibility isolation
$privPub = $hub->publishStandard([
    'title' => 'Private Member Only Standard',
    'category' => 'architecture',
    'severity' => 'tip',
    'visibility' => 'member_only',
    'summary' => 'Scoped exclusively to member ada and platform admins.',
    'content_markdown' => 'Private member-only standard body for batch visibility testing.',
], ['tier' => 'member', 'actor' => 'member:ada', 'member_id' => 'ada']);
$privSlug = $privPub['standard']['slug'];

$batchOwn = $hub->getStandardsBatch(
    [$slug, $privSlug, $slug, 'non-existent-slug'],
    false,
    ['tier' => 'member', 'actor' => 'member:ada', 'member_id' => 'ada']
);
assertTrue($batchOwn['requested_count'] === 3, 'Batch deduplicates slugs while preserving order');
assertTrue($batchOwn['count'] === 2, 'Owner retrieves both public and own private standard');
assertTrue($batchOwn['standards'][0]['slug'] === $slug && $batchOwn['standards'][1]['slug'] === $privSlug, 'Batch preserves requested slug order');
assertTrue($batchOwn['missing'] === ['non-existent-slug'], 'Batch reports missing slugs cleanly');

$batchOther = $hub->getStandardsBatch(
    [$slug, $privSlug],
    true,
    ['tier' => 'member', 'actor' => 'member:grace', 'member_id' => 'grace']
);
assertTrue($batchOther['count'] === 1 && $batchOther['missing'] === [$privSlug], 'Other member sees member_only standard as missing');
assertTrue(is_array($batchOther['standards'][0]['revisions'] ?? null), 'include_revisions attaches revision history');

$overLimitRejected = false;
try {
    $hub->getStandardsBatch(['s1', 's2', 's3', 's4', 's5', 's6', 's7', 's8', 's9', 's10', 's11']);
} catch (\InvalidArgumentException $e) {
    $overLimitRejected = str_contains($e->getMessage(), 'cannot exceed 10');
}
assertTrue($overLimitRejected, 'Batch retrieval rejects more than 10 unique slugs');

// 13. Chronological Hub Activity feed with visibility isolation and filtering
$graceActivity = $hub->getHubActivity(['limit' => 50], ['tier' => 'member', 'actor' => 'member:grace', 'member_id' => 'grace']);
assertTrue($graceActivity['count'] >= 3, 'Activity feed merges revisions, endorsements, features, and comments');
assertTrue(is_string($graceActivity['sync_cursor']) && $graceActivity['sync_cursor'] !== '', 'Activity feed returns sync_cursor');
$leakedPrivate = false;
foreach ($graceActivity['events'] as $ev) {
    if (($ev['target_slug'] ?? '') === $privSlug) {
        $leakedPrivate = true;
    }
}
assertTrue(!$leakedPrivate, 'Activity feed never leaks member_only standard events to other members');

$revOnly = $hub->getHubActivity(['event_type' => 'revisions', 'limit' => 50], ['tier' => 'member', 'actor' => 'member:ada', 'member_id' => 'ada']);
assertTrue($revOnly['count'] >= 1, 'Owner sees revision events');
$sawOwnPrivate = false;
foreach ($revOnly['events'] as $ev) {
    assertTrue($ev['type'] === 'standard_revision', 'event_type=revisions returns only standard_revision events');
    if (($ev['target_slug'] ?? '') === $privSlug) {
        $sawOwnPrivate = true;
    }
}
assertTrue($sawOwnPrivate, 'Owner sees own member_only revision event');

$futureActivity = $hub->getHubActivity(['since' => '2099-01-01T00:00:00Z'], ['tier' => 'admin', 'actor' => 'root_admin']);
assertTrue($futureActivity['count'] === 0 && $futureActivity['sync_cursor'] === null, 'Future since returns empty activity feed and null sync_cursor');

$badEventTypeRejected = false;
try {
    $hub->getHubActivity(['event_type' => 'invalid_type']);
} catch (\InvalidArgumentException $e) {
    $badEventTypeRejected = str_contains($e->getMessage(), 'Invalid event_type');
}
assertTrue($badEventTypeRejected, 'Invalid event_type filter must be rejected');

// 14. Deterministic Markdown / JSON Standards Bundle Export
$mdExport1 = $hub->exportStandardsBundle([], ['tier' => 'member', 'actor' => 'member:grace', 'member_id' => 'grace']);
$mdExport2 = $hub->exportStandardsBundle([], ['tier' => 'member', 'actor' => 'member:grace', 'member_id' => 'grace']);
assertTrue($mdExport1['format'] === 'markdown' && $mdExport1['trust_level'] === 'verified', 'Export defaults to verified markdown');
assertTrue($mdExport1['includes_unverified'] === false, 'Default verified export sets includes_unverified=false');
assertTrue($mdExport1['count'] >= 1, 'Verified export contains at least one verified standard');
assertTrue(strlen((string) $mdExport1['bundle_hash']) === 64 && $mdExport1['bundle_hash'] === $mdExport2['bundle_hash'], 'Export produces deterministic SHA-256 bundle_hash');
assertTrue(str_contains((string) $mdExport1['content_markdown'], '# PapiHost Engineering Standards Handbook'), 'Markdown export includes handbook heading');
assertTrue(!str_contains((string) $mdExport1['content_markdown'], $privSlug), 'Other member export never leaks member_only standards');
assertTrue(!str_contains((string) $mdExport1['content_markdown'], '> **WARNING**'), 'Verified-only export omits unverified warning banner');

$jsonExport = $hub->exportStandardsBundle(
    ['format' => 'json', 'trust_level' => 'all', 'include_examples' => false],
    ['tier' => 'member', 'actor' => 'member:ada', 'member_id' => 'ada']
);
assertTrue($jsonExport['format'] === 'json' && $jsonExport['includes_unverified'] === true, 'All-trust JSON export flags includes_unverified=true');
$sawHydratedPrivate = false;
foreach ($jsonExport['standards'] as $expStd) {
    assertTrue(trim((string) ($expStd['content_markdown'] ?? '')) !== '', 'Exported standards hydrate full content_markdown body');
    assertTrue(!array_key_exists('examples_markdown', $expStd), 'include_examples=false omits examples_markdown');
    if (($expStd['slug'] ?? '') === $privSlug) {
        $sawHydratedPrivate = true;
    }
}
assertTrue($sawHydratedPrivate, 'Owner JSON export includes own member_only standard with hydrated body');

$mdAllExport = $hub->exportStandardsBundle(['trust_level' => 'all'], ['tier' => 'admin', 'actor' => 'root_admin']);
assertTrue(str_contains((string) $mdAllExport['content_markdown'], '> **WARNING**'), 'Non-verified Markdown export includes explicit caution banner');

$badExportFormatRejected = false;
try {
    $hub->exportStandardsBundle(['format' => 'yaml']);
} catch (\InvalidArgumentException $e) {
    $badExportFormatRejected = str_contains($e->getMessage(), 'format must be');
}
assertTrue($badExportFormatRejected, 'Invalid export format must be rejected');

// 15. Project-level standards adoption & drift status
$adoptStatus = $hub->getProjectAdoptionStatus(
    ['project_name' => 'demo-app'],
    ['tier' => 'member', 'actor' => 'member:grace', 'member_id' => 'grace']
);
assertTrue($adoptStatus['project_name'] === 'demo-app', 'Adoption status echoes project_name');
assertTrue(isset($adoptStatus['summary']['compliance_pct']) && $adoptStatus['summary']['total_applicable'] >= 1, 'Adoption status computes applicability and compliance_pct');
assertTrue(is_array($adoptStatus['adopted_current']) && is_array($adoptStatus['needs_review']) && is_array($adoptStatus['pending_must']), 'Adoption status returns structured compliance buckets');

$badProjectRejected = false;
try {
    $hub->getProjectAdoptionStatus(['project_name' => '']);
} catch (\InvalidArgumentException $e) {
    $badProjectRejected = str_contains($e->getMessage(), 'project_name is required');
}
assertTrue($badProjectRejected, 'Empty project_name must be rejected');

// 16. Batch standard moderation (dry_run, secret scan, per-item error isolation, transactional apply)
$batchDraft = $hub->publishStandard(
    [
        'title' => 'Batch Review PHP Test Draft',
        'category' => 'operations',
        'severity' => 'should',
        'summary' => 'Community draft used to verify reviewStandardsBatch in PHP.',
        'content_markdown' => 'Preview batch moderation changes with dry_run before applying.',
    ],
    ['tier' => 'member', 'actor' => 'member:grace', 'member_id' => 'grace']
);
$batchDraftSlug = (string) $batchDraft['standard']['slug'];

$batchPreview = $hub->reviewStandardsBatch(
    [
        'dry_run' => true,
        'items' => [
            ['slug' => $batchDraftSlug, 'trust_level' => 'verified', 'moderation_notes' => 'Looks good.'],
            ['slug' => $batchDraftSlug, 'trust_level' => 'archived'],
            ['slug' => 'non-existent-std', 'trust_level' => 'verified'],
            ['slug' => $batchDraftSlug, 'trust_level' => 'verified', 'moderation_notes' => 'Secret sk-proj-ABCDEFGHIJKLMNOPQRSTUVWXYZ123456'],
        ],
    ],
    ['tier' => 'admin', 'actor' => 'root_admin']
);
assertTrue($batchPreview['dry_run'] === true && $batchPreview['count'] === 1 && $batchPreview['error_count'] === 3, 'Batch review dry_run isolates duplicate, missing, and secret-bearing items');

$batchApply = $hub->reviewStandardsBatch(
    [
        'dry_run' => false,
        'items' => [
            ['slug' => $batchDraftSlug, 'trust_level' => 'verified', 'moderation_notes' => 'Batch verified in PHP test.'],
        ],
    ],
    ['tier' => 'admin', 'actor' => 'root_admin']
);
assertTrue($batchApply['dry_run'] === false && $batchApply['count'] === 1 && $batchApply['error_count'] === 0, 'Batch review applies valid item transactionally');
$verifiedAfterBatch = $hub->getStandard($batchDraftSlug, false, ['tier' => 'admin', 'actor' => 'root_admin']);
assertTrue($verifiedAfterBatch['standard']['trust_level'] === 'verified', 'Standard trust_level updated to verified after reviewStandardsBatch');

echo "PASS: agent_hub_test.php (16/16 assertions passed)\n";

