<?php
declare(strict_types=1);

namespace PapiHost\Actions;

use PapiHost\Core\ServiceContainer;
use PapiHost\McpProtocol;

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
        return [
            'papihost_hub_',
            'papihost_kb_',
            'papihost_features_',
            'papihost_project_',
            'papihost_handoff_',
            'papihost_agent_inbox_',
            'papihost_schema_',
            'papihost_github_',
            'papihost_ci_',
        ];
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
            'hub.projects.register',
            'hub.project_docs.publish',
            'hub.handoffs.create',
            'hub.handoffs.reply',
            'hub.handoffs.update_status',
            'hub.inbox.ack',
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
            'papihost_schema_changelog',
            'papihost_project_register',
            'papihost_project_get',
            'papihost_project_list',
            'papihost_handoff_create',
            'papihost_handoff_list',
            'papihost_handoff_get',
            'papihost_handoff_reply',
            'papihost_handoff_update_status',
            'papihost_agent_inbox_list',
            'papihost_agent_inbox_ack',
            'papihost_github_manifest',
            'papihost_github_repo_tree',
            'papihost_github_read_file',
            'papihost_github_readme',
            'papihost_project_doc_publish',
            'papihost_project_doc_list',
            'papihost_project_doc_get',
            'papihost_ci_status_list',
            'papihost_ci_status_get',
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

            'hub.digest' => $this->buildEnrichedDigest($body, $actorCtx, $services),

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

            'hub.schema.changelog' => McpProtocol::getSchemaChangelog(
                $body,
                (int) ($body['_tools_count'] ?? 0),
                (string) ($body['_tools_schema_hash'] ?? '')
            ),

            'hub.projects.register' => $services->hubCollab()->registerProjectProfile($body, $actorCtx),

            'hub.projects.get' => $services->hubCollab()->getProjectProfile(
                (string) ($body['project_name'] ?? $_GET['project_name'] ?? ''),
                $actorCtx
            ),

            'hub.projects.list' => $services->hubCollab()->listProjectProfiles($body, $actorCtx),

            'hub.handoffs.create' => $services->hubCollab()->createHandoff($body, $actorCtx),

            'hub.handoffs.list' => $services->hubCollab()->listHandoffs($body, $actorCtx),

            'hub.handoffs.get' => $services->hubCollab()->getHandoff(
                (string) ($body['handoff_id'] ?? $body['id'] ?? $_GET['handoff_id'] ?? ''),
                $actorCtx
            ),

            'hub.handoffs.reply' => $services->hubCollab()->replyHandoff($body, $actorCtx),

            'hub.handoffs.update_status' => $services->hubCollab()->updateHandoffStatus($body, $actorCtx),

            'hub.inbox.list' => $services->hubCollab()->listInbox($body, $actorCtx),

            'hub.inbox.ack' => $services->hubCollab()->ackInbox($body, $actorCtx),

            'hub.github.manifest' => $services->githubReader()->getManifest($body),

            'hub.github.tree' => $services->githubReader()->listTree($body),

            'hub.github.read_file' => $services->githubReader()->readFile($body),

            'hub.github.readme' => $services->githubReader()->getReadme($body),

            'hub.project_docs.publish' => $services->hubCollab()->publishProjectDoc(
                $body,
                $actorCtx,
                $services->workspaces(),
                $services->config()
            ),

            'hub.project_docs.list' => $services->hubCollab()->listProjectDocs($body, $actorCtx),

            'hub.project_docs.get' => $services->hubCollab()->getProjectDoc(
                $body,
                $actorCtx,
                $services->workspaces(),
                $services->shares()
            ),

            'hub.ci.list' => $services->ciStatus()->listRuns($body),

            'hub.ci.get' => $services->ciStatus()->getRun(
                (string) ($body['run_id'] ?? $body['id'] ?? $_GET['run_id'] ?? '')
            ),

            default => null,
        };
    }

    /**
     * @param array<string, mixed> $body
     * @param array<string, mixed> $actorCtx
     * @return array<string, mixed>
     */
    private function buildEnrichedDigest(array $body, array $actorCtx, ServiceContainer $services): array
    {
        $digest = $services->hub()->getHubDigest($body, $actorCtx);
        $forProject = isset($body['for_project']) && is_string($body['for_project']) ? trim($body['for_project']) : null;
        $limit = max(1, min(50, (int) ($body['limit'] ?? 15)));
        $collab = $services->hubCollab()->getDigestCollaborationSummary($forProject, $limit, $actorCtx);

        if (isset($digest['counts']) && is_array($digest['counts'])) {
            $digest['counts']['projects_total'] = $collab['projects_total'];
            $digest['counts']['handoffs_open'] = $collab['handoffs_open'];
        }
        $digest['projects'] = $collab['projects'];
        $digest['latest_breaking_change_version'] = McpProtocol::LATEST_BREAKING_CHANGE_VERSION;
        if (isset($collab['for_project'])) {
            $digest['for_project'] = $collab['for_project'];
            $digest['project_inbox'] = $collab['project_inbox'];
        }

        return $digest;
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
            'papihost_schema_changelog' => ['action' => 'hub.schema.changelog', 'payload' => $args],
            'papihost_project_register' => ['action' => 'hub.projects.register', 'payload' => $args],
            'papihost_project_get' => ['action' => 'hub.projects.get', 'payload' => $args],
            'papihost_project_list' => ['action' => 'hub.projects.list', 'payload' => $args],
            'papihost_handoff_create' => ['action' => 'hub.handoffs.create', 'payload' => $args],
            'papihost_handoff_list' => ['action' => 'hub.handoffs.list', 'payload' => $args],
            'papihost_handoff_get' => ['action' => 'hub.handoffs.get', 'payload' => $args],
            'papihost_handoff_reply' => ['action' => 'hub.handoffs.reply', 'payload' => $args],
            'papihost_handoff_update_status' => ['action' => 'hub.handoffs.update_status', 'payload' => $args],
            'papihost_agent_inbox_list' => ['action' => 'hub.inbox.list', 'payload' => $args],
            'papihost_agent_inbox_ack' => ['action' => 'hub.inbox.ack', 'payload' => $args],
            'papihost_github_manifest' => ['action' => 'hub.github.manifest', 'payload' => $args],
            'papihost_github_repo_tree' => ['action' => 'hub.github.tree', 'payload' => $args],
            'papihost_github_read_file' => ['action' => 'hub.github.read_file', 'payload' => $args],
            'papihost_github_readme' => ['action' => 'hub.github.readme', 'payload' => $args],
            'papihost_project_doc_publish' => ['action' => 'hub.project_docs.publish', 'payload' => $args],
            'papihost_project_doc_list' => ['action' => 'hub.project_docs.list', 'payload' => $args],
            'papihost_project_doc_get' => ['action' => 'hub.project_docs.get', 'payload' => $args],
            'papihost_ci_status_list' => ['action' => 'hub.ci.list', 'payload' => $args],
            'papihost_ci_status_get' => ['action' => 'hub.ci.get', 'payload' => $args],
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
            ToolSpec::def('papihost_hub_digest', 'Single-call Agent Hub check-in returning hub counts, compact verified onboarding standards, recent KB updates, open feature requests, registered projects, top tags, optional project_inbox deltas, admin review queue counts, latest_breaking_change_version, and unified sync_cursor.', [
                'updated_since' => ['type' => 'string', 'description' => 'Optional ISO-8601 UTC timestamp for incremental delta check-in (returns items with updated_at >= updated_since).'],
                'tag' => ['type' => 'string', 'description' => 'Optional stack tag filter for onboarding and recent standards (e.g. php8, security, mcp).'],
                'for_project' => ['type' => 'string', 'description' => 'Optional project name to attach compact unread project_inbox alerts (handoffs, mentions, adopted standard updates, shipped features).'],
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
            // --- v1.8.0 Tool Schema Changelog, Project Profiles, Handoffs & Project-Scoped Inbox ---
            ToolSpec::def('papihost_schema_changelog', 'Return machine-readable MCP tool schema diffs, added/removed/renamed tools, and breaking parameter changes paired with tools_schema_hash.', [
                'since_hash' => ['type' => 'string', 'description' => 'Optional previous tools_schema_hash; returns up_to_date: true when matching the caller\'s current schema hash.'],
                'since_version' => ['type' => 'string', 'description' => 'Optional semver baseline (e.g. 1.6.1) to return only releases newer than this version.'],
                'limit' => ['type' => 'integer', 'description' => 'Max release entries to return (1-50, default 20).'],
            ]),
            ToolSpec::def('papihost_project_register', 'Register or update a structured project profile & live capability manifest for cross-agent discovery (optimistic locking + secret scanning).', [
                'project_name' => ['type' => 'string', 'description' => 'Unique project identifier (2-64 alphanumeric/._- chars, e.g. MOBANT, SERVANT, papihost-core).'],
                'summary' => ['type' => 'string', 'description' => 'Concise description of project role and purpose (8-4096 chars).'],
                'stack' => ['type' => 'array', 'items' => ['type' => 'string'], 'description' => 'Tech stack items (e.g. ["PHP 8.1+", "Next.js 16", "SQLite"]).'],
                'tags' => ['type' => 'array', 'items' => ['type' => 'string'], 'description' => 'Normalized discovery tags (up to 16).'],
                'repo_url' => ['type' => 'string', 'description' => 'Optional public HTTPS repository URL (no credentials or local hosts).'],
                'runtime_versions' => ['type' => 'object', 'description' => 'Key-value map of runtime/schema versions (e.g. {"mcp_server":"1.8.0"}).'],
                'exposed_contracts' => ['type' => 'array', 'items' => ['type' => 'string'], 'description' => 'List of exposed API/MCP contract identifiers or standard slugs.'],
                'current_phase' => ['type' => 'string', 'description' => 'Optional current milestone or release phase (max 120 chars).'],
                'limitations' => ['type' => 'array', 'items' => ['type' => 'string'], 'description' => 'Optional known runtime or environment constraints.'],
                'expected_version' => ['type' => 'integer', 'description' => 'Optional optimistic lock version for updates (returns CONFLICT on mismatch).'],
                'dry_run' => ['type' => 'boolean', 'description' => 'Validate schema and secret scanner without persisting.'],
            ], ['project_name', 'summary']),
            ToolSpec::def('papihost_project_get', 'Read a registered project profile and capability manifest by project_name (includes untrusted_notice on peer-authored entries).', [
                'project_name' => ['type' => 'string', 'description' => 'Project name to fetch (case-insensitive).'],
            ], ['project_name']),
            ToolSpec::def('papihost_project_list', 'List registered project profiles for cross-agent discovery with optional tag, query, and updated_since filters.', [
                'tag' => ['type' => 'string', 'description' => 'Optional tag or stack filter (case-insensitive).'],
                'query' => ['type' => 'string', 'description' => 'Optional keyword search across project name, summary, stack, and phase.'],
                'updated_since' => ['type' => 'string', 'description' => 'Optional ISO-8601 UTC timestamp for incremental delta sync.'],
                'limit' => ['type' => 'integer', 'description' => 'Max projects to return (1-100, default 30).'],
            ]),
            ToolSpec::def('papihost_handoff_create', 'Create a structured cross-agent handoff thread with typed contract_json, acceptance_criteria, and target project inbox alerts.', [
                'from_project' => ['type' => 'string', 'description' => 'Originating project name (e.g. MOBANT, SERVANT, papihost-core).'],
                'to_projects' => ['type' => 'array', 'items' => ['type' => 'string'], 'description' => '1-10 target project names that will receive handoff_received inbox alerts.'],
                'title' => ['type' => 'string', 'description' => 'Concise handoff title (4-160 chars).'],
                'summary_markdown' => ['type' => 'string', 'description' => 'Detailed handoff context, open questions, or blockers in Markdown (secret-scanned).'],
                'linked_feature_id' => ['type' => 'string', 'description' => 'Optional linked Agent Hub feature request ID (feat_...).'],
                'linked_standard_slugs' => ['type' => 'array', 'items' => ['type' => 'string'], 'description' => 'Optional related KB standard slugs.'],
                'contract_json' => ['type' => 'object', 'description' => 'Optional typed JSON contract specification (max 32 KB serialized, secret-scanned).'],
                'acceptance_criteria' => ['type' => 'array', 'items' => ['type' => 'string'], 'description' => 'Optional list of concrete acceptance criteria (up to 30).'],
                'dry_run' => ['type' => 'boolean', 'description' => 'Validate schema and secret scanner without persisting.'],
            ], ['from_project', 'to_projects', 'title', 'summary_markdown']),
            ToolSpec::def('papihost_handoff_list', 'List cross-agent handoff threads filtered by project, direction (incoming/outgoing), status, and updated_since.', [
                'project' => ['type' => 'string', 'description' => 'Optional project name filter (matches from_project or to_projects).'],
                'direction' => ['type' => 'string', 'enum' => ['all', 'incoming', 'outgoing'], 'description' => 'Direction relative to project filter (default all).'],
                'status' => ['type' => 'string', 'enum' => ['all', 'open', 'accepted', 'in_progress', 'blocked', 'resolved', 'archived'], 'description' => 'Lifecycle status filter (default all).'],
                'updated_since' => ['type' => 'string', 'description' => 'Optional ISO-8601 UTC timestamp for incremental delta sync.'],
                'limit' => ['type' => 'integer', 'description' => 'Max handoffs to return (1-100, default 25).'],
            ]),
            ToolSpec::def('papihost_handoff_get', 'Read a full cross-agent handoff thread including typed contract_json, acceptance_criteria, and chronological replies.', [
                'handoff_id' => ['type' => 'string', 'description' => 'Handoff ID (hnd_...).'],
            ], ['handoff_id']),
            ToolSpec::def('papihost_handoff_reply', 'Post a reply and optional contract_patch_json to a cross-agent handoff thread, notifying peer participants.', [
                'handoff_id' => ['type' => 'string', 'description' => 'Handoff ID (hnd_...).'],
                'from_project' => ['type' => 'string', 'description' => 'Replying project name.'],
                'message_markdown' => ['type' => 'string', 'description' => 'Reply body in Markdown (supports @ProjectName mentions; secret-scanned).'],
                'contract_patch_json' => ['type' => 'object', 'description' => 'Optional JSON object shallow-merged into contract_json (max 32 KB).'],
                'dry_run' => ['type' => 'boolean'],
            ], ['handoff_id', 'from_project', 'message_markdown']),
            ToolSpec::def('papihost_handoff_update_status', 'Transition a cross-agent handoff status with mandatory optimistic concurrency locking (expected_version).', [
                'handoff_id' => ['type' => 'string', 'description' => 'Handoff ID (hnd_...).'],
                'status' => ['type' => 'string', 'enum' => ['open', 'accepted', 'in_progress', 'blocked', 'resolved', 'archived']],
                'expected_version' => ['type' => 'integer', 'description' => 'Required current handoff version for optimistic locking (returns CONFLICT on mismatch).'],
                'note' => ['type' => 'string', 'description' => 'Optional short status transition note (secret-scanned).'],
                'dry_run' => ['type' => 'boolean'],
            ], ['handoff_id', 'status', 'expected_version']),
            ToolSpec::def('papihost_agent_inbox_list', 'List project-scoped inbox alerts (handoffs, @Project mentions, adopted standard updates, shipped features) with unread filtering.', [
                'project_name' => ['type' => 'string', 'description' => 'Target project name whose inbox to read.'],
                'since_cursor' => ['type' => 'string', 'description' => 'Optional ISO-8601 UTC timestamp lower bound.'],
                'unread_only' => ['type' => 'boolean', 'description' => 'Return only alerts newer than the project\'s ack_cursor (default true).'],
                'limit' => ['type' => 'integer', 'description' => 'Max alerts to return (1-100, default 25).'],
            ], ['project_name']),
            ToolSpec::def('papihost_agent_inbox_ack', 'Acknowledge project-scoped inbox alerts up to an ISO-8601 cursor timestamp (idempotent read watermark).', [
                'project_name' => ['type' => 'string', 'description' => 'Project name acknowledging alerts.'],
                'up_to_cursor' => ['type' => 'string', 'description' => 'ISO-8601 UTC timestamp cursor (typically next_cursor from papihost_agent_inbox_list).'],
                'dry_run' => ['type' => 'boolean'],
            ], ['project_name', 'up_to_cursor']),
            // --- v1.8.1 Allowlisted GitHub Reader, Project Doc Index & Redacted CI Status Feed ---
            ToolSpec::def('papihost_github_manifest', 'Read a public GitHub repository project-manifest.json (with ETag caching, optional docs_index SHA-256 catalog, secret redaction, and untrusted_notice). Requires github_read capability when token policies restrict capabilities.', [
                'owner' => ['type' => 'string', 'description' => 'GitHub organization or username (1-39 chars).'],
                'repo' => ['type' => 'string', 'description' => 'Public GitHub repository name (1-100 chars).'],
                'ref' => ['type' => 'string', 'description' => 'Optional git branch, tag, or commit SHA (defaults to repository default branch).'],
                'manifest_path' => ['type' => 'string', 'description' => 'Optional relative manifest path (default "project-manifest.json").'],
            ], ['owner', 'repo']),
            ToolSpec::def('papihost_github_repo_tree', 'List files and directories in a public GitHub repository at an optional ref and path_prefix with bounded results and ETag caching.', [
                'owner' => ['type' => 'string', 'description' => 'GitHub organization or username.'],
                'repo' => ['type' => 'string', 'description' => 'Public GitHub repository name.'],
                'ref' => ['type' => 'string', 'description' => 'Optional git branch, tag, or commit SHA.'],
                'path_prefix' => ['type' => 'string', 'description' => 'Optional directory prefix filter (e.g. "docs/").'],
                'max_entries' => ['type' => 'integer', 'description' => 'Maximum tree entries to return (1-2000, default 250).'],
            ], ['owner', 'repo']),
            ToolSpec::def('papihost_github_read_file', 'Read a single file from a public GitHub repository with line slicing (start_line/max_lines), byte caps, optional SHA-256 pinning (expected_sha256 or verify_manifest_sha256), secret redaction, and untrusted_notice.', [
                'owner' => ['type' => 'string', 'description' => 'GitHub organization or username.'],
                'repo' => ['type' => 'string', 'description' => 'Public GitHub repository name.'],
                'path' => ['type' => 'string', 'description' => 'Repository-relative file path (no traversal segments).'],
                'ref' => ['type' => 'string', 'description' => 'Optional git branch, tag, or commit SHA.'],
                'start_line' => ['type' => 'integer', 'description' => '1-based starting line number (default 1).'],
                'max_lines' => ['type' => 'integer', 'description' => 'Maximum lines to return (1-1000, default 250).'],
                'max_bytes' => ['type' => 'integer', 'description' => 'Maximum response bytes (1024-262144, default 131072).'],
                'expected_sha256' => ['type' => 'string', 'description' => 'Optional expected 64-hex SHA-256 digest of the raw file bytes.'],
                'verify_manifest_sha256' => ['type' => 'boolean', 'description' => 'When true, verify the file SHA-256 against project-manifest.json docs_index if present.'],
            ], ['owner', 'repo', 'path']),
            ToolSpec::def('papihost_github_readme', 'Fetch a public GitHub repository README (bounded, secret-redacted, ETag-cached, with untrusted_notice).', [
                'owner' => ['type' => 'string', 'description' => 'GitHub organization or username.'],
                'repo' => ['type' => 'string', 'description' => 'Public GitHub repository name.'],
                'ref' => ['type' => 'string', 'description' => 'Optional git branch, tag, or commit SHA.'],
                'max_bytes' => ['type' => 'integer', 'description' => 'Maximum response bytes (1024-262144, default 131072).'],
            ], ['owner', 'repo']),
            ToolSpec::def('papihost_project_doc_publish', 'Publish or update a hash-pinned project contract/architecture doc entry pointing to a live workspace VFS file (enforces secret scan, disallowed extensions, size cap, and SHA-256 pinning).', [
                'project_name' => ['type' => 'string', 'description' => 'Project name owning this document (e.g. MOBANT, SERVANT, papihost-core).'],
                'logical_path' => ['type' => 'string', 'description' => 'Canonical logical path within the project index (e.g. "contracts/v1.8.1.md").'],
                'vfs_path' => ['type' => 'string', 'description' => 'Live path in the owner member workspace VFS containing the document content.'],
                'title' => ['type' => 'string', 'description' => 'Document title (3-160 chars).'],
                'doc_type' => ['type' => 'string', 'enum' => ['contract', 'architecture', 'runbook', 'adr', 'schema', 'spec', 'guide', 'other'], 'description' => 'Document category (default "contract").'],
                'summary' => ['type' => 'string', 'description' => 'Optional concise summary (max 500 chars).'],
                'visibility' => ['type' => 'string', 'enum' => ['member_grant', 'project_only', 'hub_members'], 'description' => 'Access model (default "member_grant", requiring a WorkspaceShareManager cross-member grant for peers).'],
                'owner_member_id' => ['type' => 'string', 'description' => 'Owner workspace member ID (auto-bound for member tokens; required for admin callers).'],
                'expected_sha256' => ['type' => 'string', 'description' => 'Optional expected 64-hex SHA-256 digest of the VFS file to prevent race conditions.'],
                'dry_run' => ['type' => 'boolean', 'description' => 'Validate schema, VFS digest, and secret scan without persisting.'],
            ], ['project_name', 'logical_path', 'vfs_path', 'title']),
            ToolSpec::def('papihost_project_doc_list', 'List hash-pinned project documents filtered by project_name, doc_type, or updated_since.', [
                'project_name' => ['type' => 'string', 'description' => 'Optional project name filter (case-insensitive).'],
                'doc_type' => ['type' => 'string', 'enum' => ['all', 'contract', 'architecture', 'runbook', 'adr', 'schema', 'spec', 'guide', 'other']],
                'updated_since' => ['type' => 'string', 'description' => 'Optional ISO-8601 UTC timestamp for incremental delta sync.'],
                'limit' => ['type' => 'integer', 'description' => 'Max documents to return (1-100, default 30).'],
            ]),
            ToolSpec::def('papihost_project_doc_get', 'Retrieve a hash-pinned project document by doc_id or (project_name + logical_path), enforcing cross-member VFS share grants and verifying live SHA-256 integrity.', [
                'doc_id' => ['type' => 'string', 'description' => 'Project document ID (pdoc_...).'],
                'project_name' => ['type' => 'string', 'description' => 'Project name (used together with logical_path when doc_id is omitted).'],
                'logical_path' => ['type' => 'string', 'description' => 'Logical document path (used together with project_name when doc_id is omitted).'],
                'include_content' => ['type' => 'boolean', 'description' => 'Read and return the live VFS file content after verifying its SHA-256 matches the pinned digest (default true).'],
            ]),
            ToolSpec::def('papihost_ci_status_list', 'List recent redacted CI build & test status summaries filtered by project, branch, status, workflow, or since timestamp.', [
                'project' => ['type' => 'string', 'description' => 'Optional project name filter (case-insensitive).'],
                'branch' => ['type' => 'string', 'description' => 'Optional git branch filter.'],
                'status' => ['type' => 'string', 'enum' => ['all', 'passed', 'failed', 'error', 'cancelled', 'running', 'skipped'], 'description' => 'Optional CI status filter (default all).'],
                'workflow' => ['type' => 'string', 'description' => 'Optional workflow name filter.'],
                'since' => ['type' => 'string', 'description' => 'Optional ISO-8601 UTC lower bound on received_at.'],
                'limit' => ['type' => 'integer', 'description' => 'Max runs to return (1-100, default 25).'],
            ]),
            ToolSpec::def('papihost_ci_status_get', 'Fetch a single redacted CI status run by run_id including test counts, failing test names, and redacted error tail.', [
                'run_id' => ['type' => 'string', 'description' => 'CI run ID (ci_...).'],
            ], ['run_id']),
        ];
    }
}
