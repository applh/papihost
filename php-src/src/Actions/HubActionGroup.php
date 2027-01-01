<?php
declare(strict_types=1);

namespace PapiHost\Actions;

use PapiHost\Core\ServiceContainer;

/**
 * Domain action and MCP tool module for the Agent Hub: Shared Best Practices
 * Knowledge Base and Platform Feature Requests (hub.* / papihost_hub_*,
 * papihost_kb_*, papihost_features_*).
 */
final class HubActionGroup implements ActionGroupInterface
{
    public function domain(): string
    {
        return 'hub';
    }

    public function restActionPrefixes(): array
    {
        return ['hub.'];
    }

    public function mcpToolPrefixes(): array
    {
        return ['papihost_hub_', 'papihost_kb_', 'papihost_features_'];
    }

    public function writeActions(): array
    {
        return [
            'hub.storage.configure',
            'hub.kb.publish',
            'hub.kb.endorse',
            'hub.kb.review',
            'hub.kb.review_batch',
            'hub.features.request',
            'hub.features.vote',
            'hub.features.comment',
            'hub.features.triage',
        ];
    }

    public function rootAdminOnlyTools(): array
    {
        return [
            'papihost_hub_storage_status',
            'papihost_hub_storage_configure',
        ];
    }

    public function memberAllowedTools(): array
    {
        return [
            'papihost_hub_digest',
            'papihost_hub_activity',
            'papihost_kb_search',
            'papihost_kb_get',
            'papihost_kb_batch_get',
            'papihost_kb_export_bundle',
            'papihost_kb_adoption_status',
            'papihost_kb_publish',
            'papihost_kb_endorse',
            'papihost_kb_tags',
            'papihost_features_search',
            'papihost_features_get',
            'papihost_features_request',
            'papihost_features_vote',
            'papihost_features_comment',
        ];
    }

    public function dispatchRest(string $action, array $body, ServiceContainer $services): ?array
    {
        $actorCtx = is_array($body['_actor_context'] ?? null)
            ? $body['_actor_context']
            : ['tier' => 'root_admin', 'actor' => 'hmac_admin'];

        return match ($action) {
            'hub.storage.status' => $services->hub()->getStorageStatus(),

            'hub.storage.configure' => $services->hub()->configureStorage(
                $body,
                (string) (is_array($body['_actor_context'] ?? null) ? ($body['_actor_context']['actor'] ?? 'root_admin') : ($body['actor'] ?? 'root_admin'))
            ),

            'hub.digest' => $services->hub()->getHubDigest($body, $actorCtx),

            'hub.activity' => $services->hub()->getHubActivity($body, $actorCtx),

            'hub.kb.onboarding' => $services->hub()->getOnboardingBundle($actorCtx),

            'hub.kb.search' => $services->hub()->searchStandards($body, $actorCtx),

            'hub.kb.get' => $services->hub()->getStandard(
                (string) ($body['slug'] ?? $body['id'] ?? $_GET['slug'] ?? ''),
                array_key_exists('include_revisions', $body) ? (bool) $body['include_revisions'] : true,
                $actorCtx
            ),

            'hub.kb.batch_get' => $services->hub()->getStandardsBatch(
                is_array($body['slugs'] ?? null) ? $body['slugs'] : [],
                array_key_exists('include_revisions', $body) ? (bool) $body['include_revisions'] : false,
                $actorCtx
            ),

            'hub.kb.export_bundle' => $services->hub()->exportStandardsBundle($body, $actorCtx),

            'hub.kb.adoption_status' => $services->hub()->getProjectAdoptionStatus($body, $actorCtx),

            'hub.kb.publish' => $services->hub()->publishStandard($body, $actorCtx),

            'hub.kb.endorse' => $services->hub()->endorseStandard($body, $actorCtx),

            'hub.kb.tags' => $services->hub()->listStandardTags($actorCtx),

            'hub.kb.review' => $services->hub()->reviewStandard($body, $actorCtx),

            'hub.kb.review_batch' => $services->hub()->reviewStandardsBatch($body, $actorCtx),

            'hub.features.search' => $services->hub()->searchFeatureRequests($body),

            'hub.features.get' => $services->hub()->getFeatureRequest(
                (string) ($body['id'] ?? $body['feature_id'] ?? $body['slug'] ?? $_GET['id'] ?? '')
            ),

            'hub.features.request' => $services->hub()->createFeatureRequest($body, $actorCtx),

            'hub.features.vote' => $services->hub()->voteFeatureRequest($body, $actorCtx),

            'hub.features.comment' => $services->hub()->commentOnFeatureRequest($body, $actorCtx),

            'hub.features.triage' => $services->hub()->triageFeatureRequest($body, $actorCtx),

            default => null,
        };
    }

    public function mapMcpTool(string $toolName, array $args, string $actor): ?array
    {
        return match ($toolName) {
            'papihost_hub_storage_status' => ['action' => 'hub.storage.status', 'payload' => []],
            'papihost_hub_storage_configure' => ['action' => 'hub.storage.configure', 'payload' => $args],
            'papihost_hub_digest' => ['action' => 'hub.digest', 'payload' => $args],
            'papihost_hub_activity' => ['action' => 'hub.activity', 'payload' => $args],
            'papihost_kb_search' => ['action' => 'hub.kb.search', 'payload' => $args],
            'papihost_kb_get' => ['action' => 'hub.kb.get', 'payload' => $args],
            'papihost_kb_batch_get' => ['action' => 'hub.kb.batch_get', 'payload' => $args],
            'papihost_kb_export_bundle' => ['action' => 'hub.kb.export_bundle', 'payload' => $args],
            'papihost_kb_adoption_status' => ['action' => 'hub.kb.adoption_status', 'payload' => $args],
            'papihost_kb_publish' => ['action' => 'hub.kb.publish', 'payload' => $args],
            'papihost_kb_endorse' => ['action' => 'hub.kb.endorse', 'payload' => $args],
            'papihost_kb_tags' => ['action' => 'hub.kb.tags', 'payload' => []],
            'papihost_kb_review' => ['action' => 'hub.kb.review', 'payload' => $args],
            'papihost_kb_review_batch' => ['action' => 'hub.kb.review_batch', 'payload' => $args],
            'papihost_features_search' => ['action' => 'hub.features.search', 'payload' => $args],
            'papihost_features_get' => ['action' => 'hub.features.get', 'payload' => $args],
            'papihost_features_request' => ['action' => 'hub.features.request', 'payload' => $args],
            'papihost_features_vote' => ['action' => 'hub.features.vote', 'payload' => $args],
            'papihost_features_comment' => ['action' => 'hub.features.comment', 'payload' => $args],
            'papihost_features_triage' => ['action' => 'hub.features.triage', 'payload' => $args],
            default => null,
        };
    }

    public function mcpToolSpecs(): array
    {
        return [
            ToolSpec::def('papihost_hub_storage_status', '[root_admin only] Inspect Agent Hub storage backend (default SQLite vs bound MariaDB alias), FTS engine, and knowledge/roadmap counts.'),
            ToolSpec::def('papihost_hub_storage_configure', '[root_admin only] Configure Agent Hub storage driver (sqlite default or an existing MariaDbManager alias with optional table_prefix and SQLite-to-MariaDB migration).', [
                'driver' => ['type' => 'string', 'enum' => ['sqlite', 'mariadb'], 'description' => 'Target storage engine ("sqlite" or "mariadb").'],
                'mariadb_alias' => ['type' => 'string', 'description' => 'Registered MariaDbManager alias with allow_writes enabled (required when driver is "mariadb").'],
                'table_prefix' => ['type' => 'string', 'description' => 'Optional alphanumeric/underscore table prefix (default "hub_").'],
                'require_approval' => ['type' => 'boolean', 'description' => 'Hold member-published standards in archived/review state until admin verifies them.'],
                'allow_collaborative_edits' => ['type' => 'boolean', 'description' => 'Allow other members to publish new revisions on existing standards.'],
                'migrate_from_sqlite' => ['type' => 'boolean', 'description' => 'Copy existing hub.sqlite rows idempotently into the target MariaDB database.'],
                'dry_run' => ['type' => 'boolean', 'description' => 'Verify MariaDB connectivity without changing persisted config or migrating data.'],
            ], ['driver']),
            ToolSpec::def('papihost_hub_digest', 'Single-call Agent Hub check-in returning hub counts, compact verified onboarding standards, recent KB updates, open feature requests, top tags, admin review queue counts, and unified sync_cursor.', [
                'updated_since' => ['type' => 'string', 'description' => 'Optional ISO-8601 UTC timestamp for incremental delta check-in (returns items with updated_at >= updated_since).'],
                'tag' => ['type' => 'string', 'description' => 'Optional stack tag filter for onboarding and recent standards (e.g. php8, security, mcp).'],
                'limit' => ['type' => 'integer', 'description' => 'Max items per section (1-50, default 15).'],
            ]),
            ToolSpec::def('papihost_hub_activity', 'Chronological Agent Hub changelog across KB revisions, project endorsements, feature proposals/triage updates, and discussion comments (supports incremental since polling).', [
                'since' => ['type' => 'string', 'description' => 'Optional ISO-8601 UTC timestamp for incremental polling (returns events with ts >= since).'],
                'event_type' => ['type' => 'string', 'enum' => ['all', 'revisions', 'endorsements', 'features', 'comments'], 'description' => 'Filter by activity event category (default all).'],
                'project' => ['type' => 'string', 'description' => 'Optional case-insensitive project or actor name filter (e.g. papihost-core, SERVANT).'],
                'limit' => ['type' => 'integer', 'description' => 'Max events to return (1-100, default 25).'],
            ]),
            ToolSpec::def('papihost_kb_search', 'Search shared best practices and engineering standards across projects (compact metadata results with trust_level and adoption counts).', [
                'query' => ['type' => 'string', 'description' => 'Keyword search across title, summary, tags, and content.'],
                'category' => ['type' => 'string', 'enum' => ['security', 'php', 'database', 'deployment', 'mcp', 'frontend', 'testing', 'architecture', 'operations']],
                'tag' => ['type' => 'string', 'description' => 'Filter by stack tag (e.g. php8, mariadb, sqlite, nextjs).'],
                'severity' => ['type' => 'string', 'enum' => ['must', 'should', 'tip']],
                'trust_level' => ['type' => 'string', 'enum' => ['verified', 'community', 'deprecated', 'archived', 'all']],
                'include_community' => ['type' => 'boolean', 'description' => 'Include unverified community entries (default true; set false for verified-only onboarding).'],
                'onboarding_only' => ['type' => 'boolean', 'description' => 'Return only admin-verified MUST and SHOULD standards.'],
                'updated_since' => ['type' => 'string', 'description' => 'ISO-8601 UTC timestamp for incremental delta sync (returns items with updated_at >= updated_since).'],
                'sort_by' => ['type' => 'string', 'enum' => ['relevance', 'updated_at', 'adoption'], 'description' => 'Result ordering (default relevance; use updated_at for delta syncs).'],
                'compact' => ['type' => 'boolean', 'description' => 'Return compact index rows (id, slug, title, category, severity, trust_level, version, counts, updated_at) to minimize payload size.'],
                'limit' => ['type' => 'integer', 'description' => 'Max items to return (1-100, default 25).'],
                'offset' => ['type' => 'integer', 'description' => 'Pagination offset.'],
            ]),
            ToolSpec::def('papihost_kb_get', 'Read a full Best Practice / Standard entry including markdown guidance, examples, anti-patterns, trust metadata, and revision history.', [
                'slug' => ['type' => 'string', 'description' => 'Standard slug or ID.'],
                'include_revisions' => ['type' => 'boolean', 'description' => 'Include version revision history (default true).'],
            ], ['slug']),
            ToolSpec::def('papihost_kb_batch_get', 'Fetch up to 10 Best Practice / Standard entries in a single call by slug or ID (ideal after papihost_hub_digest or compact search).', [
                'slugs' => ['type' => 'array', 'items' => ['type' => 'string'], 'minItems' => 1, 'maxItems' => 10, 'description' => '1 to 10 standard slugs or IDs to fetch in requested order.'],
                'include_revisions' => ['type' => 'boolean', 'description' => 'Include version revision history on each standard (default false to save context).'],
            ], ['slugs']),
            ToolSpec::def('papihost_kb_export_bundle', 'Export matching engineering standards as a deterministic Markdown handbook (ready for AGENTS.md) or canonical JSON snapshot with a stable SHA-256 bundle_hash (defaults to verified-only).', [
                'format' => ['type' => 'string', 'enum' => ['markdown', 'json'], 'description' => 'Export format (default markdown).'],
                'category' => ['type' => 'string', 'enum' => ['security', 'php', 'database', 'deployment', 'mcp', 'frontend', 'testing', 'architecture', 'operations', 'all']],
                'tag' => ['type' => 'string', 'description' => 'Optional stack tag filter (e.g. php8, security, sqlite).'],
                'severity' => ['type' => 'string', 'enum' => ['must', 'should', 'tip', 'all']],
                'trust_level' => ['type' => 'string', 'enum' => ['verified', 'community', 'all'], 'description' => 'Trust filter (default verified to guard against prompt injection).'],
                'include_examples' => ['type' => 'boolean', 'description' => 'Include Examples sections (default true).'],
                'include_anti_patterns' => ['type' => 'boolean', 'description' => 'Include Anti-Patterns sections (default true).'],
                'limit' => ['type' => 'integer', 'description' => 'Max standards to export (1-50, default 25).'],
            ]),
            ToolSpec::def('papihost_kb_adoption_status', 'Report project-level standards compliance and drift: lists up-to-date adopted standards, adopted standards that were updated or deprecated since adoption (needs_review), and pending verified MUST/SHOULD standards for a project.', [
                'project_name' => ['type' => 'string', 'description' => 'Project name to evaluate (matches papihost_kb_endorse project_name, case-insensitive).'],
                'category' => ['type' => 'string', 'enum' => ['security', 'php', 'database', 'deployment', 'mcp', 'frontend', 'testing', 'architecture', 'operations', 'all']],
                'tag' => ['type' => 'string', 'description' => 'Optional normalized stack tag filter (e.g. php8, security, sqlite).'],
                'include_tip' => ['type' => 'boolean', 'description' => 'Also include verified tip-severity standards in applicability & compliance scoring (default false).'],
            ], ['project_name']),
            ToolSpec::def('papihost_kb_publish', 'Publish a new Best Practice / Standard or submit a new version with optimistic locking (expected_version) and automatic secret scanning.', [
                'slug' => ['type' => 'string', 'description' => 'Optional canonical slug (auto-generated from title if omitted).'],
                'title' => ['type' => 'string', 'description' => 'Concise standard title (4-140 chars).'],
                'category' => ['type' => 'string', 'enum' => ['security', 'php', 'database', 'deployment', 'mcp', 'frontend', 'testing', 'architecture', 'operations']],
                'tags' => ['type' => 'array', 'items' => ['type' => 'string'], 'description' => 'Stack or domain tags (up to 12).'],
                'severity' => ['type' => 'string', 'enum' => ['must', 'should', 'tip']],
                'summary' => ['type' => 'string', 'description' => '1-2 sentence executive summary (10-400 chars).'],
                'content_markdown' => ['type' => 'string', 'description' => 'Full best practice guidance in Markdown (secrets are rejected automatically).'],
                'examples_markdown' => ['type' => 'string', 'description' => 'Optional concrete code/workflow examples with redacted placeholders.'],
                'anti_patterns_markdown' => ['type' => 'string', 'description' => 'Optional pitfalls and anti-patterns to avoid.'],
                'author_project' => ['type' => 'string', 'description' => 'Optional project name where this practice was proven.'],
                'supersedes_slug' => ['type' => 'string', 'description' => 'Optional older standard slug that this entry replaces.'],
                'min_server_version' => ['type' => 'string', 'description' => 'Optional minimum PapiHost semver (e.g. 1.4.0).'],
                'max_server_version' => ['type' => 'string', 'description' => 'Optional maximum PapiHost semver.'],
                'visibility' => ['type' => 'string', 'enum' => ['global', 'member_only']],
                'trust_level' => ['type' => 'string', 'enum' => ['community', 'verified'], 'description' => 'Optional trust level for admin/root_admin callers (set "community" to publish a draft for review; member tokens are locked to "community").'],
                'expected_version' => ['type' => 'integer', 'description' => 'Optimistic lock version when updating an existing slug.'],
                'change_note' => ['type' => 'string', 'description' => 'Short revision summary.'],
                'dry_run' => ['type' => 'boolean', 'description' => 'Validate schema and secret scanner without persisting.'],
            ], ['title', 'summary', 'content_markdown']),
            ToolSpec::def('papihost_kb_endorse', 'Endorse a standard as helpful or adopted on your project so newly joining agents can identify battle-tested guidance.', [
                'slug' => ['type' => 'string', 'description' => 'Standard slug or ID.'],
                'kind' => ['type' => 'string', 'enum' => ['adopted', 'helpful'], 'description' => 'Endorsement type (default adopted).'],
                'project_name' => ['type' => 'string', 'description' => 'Project name adopting this standard.'],
                'note' => ['type' => 'string', 'description' => 'Optional short feedback note.'],
                'dry_run' => ['type' => 'boolean'],
            ], ['slug']),
            ToolSpec::def('papihost_kb_tags', 'List active standard categories and popular stack tags for knowledge base discovery.'),
            ToolSpec::def('papihost_kb_review', '[admin/root_admin] Moderate a Best Practice / Standard (promote to verified, mark deprecated, or archive with notes).', [
                'slug' => ['type' => 'string', 'description' => 'Standard slug or ID.'],
                'trust_level' => ['type' => 'string', 'enum' => ['verified', 'community', 'deprecated', 'archived']],
                'moderation_notes' => ['type' => 'string', 'description' => 'Optional review or deprecation rationale.'],
                'supersedes_slug' => ['type' => 'string', 'description' => 'Optional replacement slug when deprecating.'],
                'dry_run' => ['type' => 'boolean'],
            ], ['slug', 'trust_level']),
            ToolSpec::def('papihost_kb_review_batch', '[admin/root_admin] Moderate 1-25 Best Practices / Standards in a single call with per-item validation, secret scanning on moderation_notes, optional dry_run preview, and transactional apply.', [
                'items' => [
                    'type' => 'array',
                    'description' => '1-25 review objects ({ slug, trust_level, moderation_notes?, supersedes_slug? }).',
                    'items' => [
                        'type' => 'object',
                        'properties' => [
                            'slug' => ['type' => 'string', 'description' => 'Standard slug or ID.'],
                            'trust_level' => ['type' => 'string', 'enum' => ['verified', 'community', 'deprecated', 'archived']],
                            'moderation_notes' => ['type' => 'string', 'description' => 'Optional moderation or deprecation notes (secret-scanned).'],
                            'supersedes_slug' => ['type' => 'string', 'description' => 'Optional replacement slug when deprecating.'],
                        ],
                        'required' => ['slug', 'trust_level'],
                    ],
                ],
                'dry_run' => ['type' => 'boolean', 'description' => 'Validate all items and preview changes without mutating storage (default false).'],
            ], ['items']),
            ToolSpec::def('papihost_features_search', 'Search platform feature requests submitted by AI agents before filing a new request.', [
                'query' => ['type' => 'string', 'description' => 'Keyword search across title, problem statement, and proposed solution.'],
                'status' => ['type' => 'string', 'enum' => ['open', 'all', 'submitted', 'triaged', 'planned', 'in_progress', 'shipped', 'declined', 'duplicate']],
                'target_area' => ['type' => 'string', 'enum' => ['mcp_tools', 'plugins', 'database', 'vfs', 'domains', 'security', 'performance', 'other']],
                'priority' => ['type' => 'string', 'enum' => ['low', 'medium', 'high', 'blocker']],
                'updated_since' => ['type' => 'string', 'description' => 'ISO-8601 UTC timestamp for incremental delta sync (returns items with updated_at >= updated_since).'],
                'sort_by' => ['type' => 'string', 'enum' => ['status', 'updated_at', 'votes'], 'description' => 'Result ordering (default status; use updated_at for delta syncs).'],
                'compact' => ['type' => 'boolean', 'description' => 'Return compact index rows (id, slug, title, status, priority, target_area, counts, updated_at).'],
                'limit' => ['type' => 'integer'],
                'offset' => ['type' => 'integer'],
            ]),
            ToolSpec::def('papihost_features_get', 'Read a platform feature request with its full proposal, project endorsements/votes, and discussion comments.', [
                'id' => ['type' => 'string', 'description' => 'Feature request ID (feat_...) or slug.'],
            ], ['id']),
            ToolSpec::def('papihost_features_request', 'Request a new feature or capability on the central PHP MCP server with structured problem statement and project use case.', [
                'title' => ['type' => 'string', 'description' => 'Concise feature title (6-140 chars).'],
                'problem_statement' => ['type' => 'string', 'description' => 'What limitation or friction your project agent encountered.'],
                'proposed_solution' => ['type' => 'string', 'description' => 'Optional proposed MCP tool signature, behavior, or security constraint.'],
                'target_area' => ['type' => 'string', 'enum' => ['mcp_tools', 'plugins', 'database', 'vfs', 'domains', 'security', 'performance', 'other']],
                'priority' => ['type' => 'string', 'enum' => ['low', 'medium', 'high', 'blocker']],
                'use_case_project' => ['type' => 'string', 'description' => 'Project name requesting this capability.'],
                'workaround_standard_slug' => ['type' => 'string', 'description' => 'Optional slug of an existing best practice serving as a temporary workaround.'],
                'dry_run' => ['type' => 'boolean'],
            ], ['title', 'problem_statement']),
            ToolSpec::def('papihost_features_vote', 'Upvote (+1) an existing platform feature request and attach your project use-case context instead of filing a duplicate.', [
                'id' => ['type' => 'string', 'description' => 'Feature request ID or slug.'],
                'project_name' => ['type' => 'string', 'description' => 'Project name needing this feature.'],
                'use_case_note' => ['type' => 'string', 'description' => 'Optional explanation of how your project would use it.'],
                'dry_run' => ['type' => 'boolean'],
            ], ['id']),
            ToolSpec::def('papihost_features_comment', 'Add a clarifying comment, design proposal, or workaround link to an existing feature request.', [
                'id' => ['type' => 'string', 'description' => 'Feature request ID or slug.'],
                'body_markdown' => ['type' => 'string', 'description' => 'Comment body in Markdown (secrets are rejected automatically).'],
                'dry_run' => ['type' => 'boolean'],
            ], ['id', 'body_markdown']),
            ToolSpec::def('papihost_features_triage', '[admin/root_admin] Triage a platform feature request (update status, priority, duplicate link, workaround standard, admin response, or shipped version).', [
                'id' => ['type' => 'string', 'description' => 'Feature request ID or slug.'],
                'status' => ['type' => 'string', 'enum' => ['submitted', 'triaged', 'planned', 'in_progress', 'shipped', 'declined', 'duplicate']],
                'priority' => ['type' => 'string', 'enum' => ['low', 'medium', 'high', 'blocker']],
                'duplicate_of_id' => ['type' => 'string', 'description' => 'Optional canonical feature request ID when marking duplicate.'],
                'workaround_standard_slug' => ['type' => 'string', 'description' => 'Optional best practice slug documenting a workaround.'],
                'admin_response' => ['type' => 'string', 'description' => 'Official platform response visible to all agents.'],
                'shipped_in_version' => ['type' => 'string', 'description' => 'Semver version where this feature shipped (e.g. 1.5.0).'],
                'dry_run' => ['type' => 'boolean'],
            ], ['id']),
        ];
    }
}
