<?php
declare(strict_types=1);

namespace PapiHost;

use PapiHost\Core\AgentConfig;
use PapiHost\Core\AtomicFileStore;
use PapiHost\Core\SqliteConnectionFactory;
use PDO;

/**
 * Central Multi-Agent Knowledge Base (Best Practices & Standards) and
 * Platform Feature Request Hub.
 *
 * Storage architecture:
 *  - Default: zero-config SQLite stored outside public/ in storage/data/hub.sqlite
 *    (IONOS NFS-safe DELETE journal mode, FTS5 with automatic LIKE fallback).
 *  - Optional root_admin override: bind to any MariaDB database alias registered in
 *    MariaDbManager (AES-256-GCM encrypted credentials, InnoDB utf8mb4, FULLTEXT,
 *    validated table_prefix, plus one-way SQLite-to-MariaDB migration).
 *
 * Security guardrails:
 *  - Server-side secret & PII scanner blocks tokens, PEM keys, and inline credentials.
 *  - Server-derived attribution (never trusts client-supplied author identifiers).
 *  - Indirect prompt-injection defense: onboarding defaults to admin-verified standards
 *    and tags community entries with explicit untrusted_notice metadata.
 *  - Native prepared statements across both SQLite and MariaDB.
 */
final class AgentHubManager
{
    public const DEFAULT_TABLE_PREFIX = 'hub_';
    public const MAX_STANDARD_BYTES = 49152; // 48 KB
    public const MAX_FEATURE_BYTES = 16384;  // 16 KB
    public const MAX_COMMENT_BYTES = 8192;   // 8 KB

    private const SLUG_REGEX = '/^[a-z0-9][a-z0-9-]{2,79}$/';
    private const TABLE_PREFIX_REGEX = '/^[a-zA-Z0-9_]{0,32}$/';
    private const MARIADB_ALIAS_REGEX = '/^[a-z0-9][a-z0-9_-]{1,47}$/';
    private const SEMVER_REGEX = '/^v?\d+\.\d+(?:\.\d+)?(?:-[a-zA-Z0-9.-]+)?$/';

    /** @var string[] */
    private const CATEGORIES = [
        'security',
        'php',
        'database',
        'deployment',
        'mcp',
        'frontend',
        'testing',
        'architecture',
        'operations',
    ];

    /** @var string[] */
    private const SEVERITIES = ['must', 'should', 'tip'];

    /** @var string[] */
    private const TRUST_LEVELS = ['community', 'verified', 'deprecated', 'archived'];

    /** @var string[] */
    private const VISIBILITIES = ['global', 'member_only'];

    /** @var string[] */
    private const FEATURE_AREAS = [
        'mcp_tools',
        'plugins',
        'database',
        'vfs',
        'domains',
        'security',
        'performance',
        'other',
    ];

    /** @var string[] */
    private const FEATURE_PRIORITIES = ['low', 'medium', 'high', 'blocker'];

    /** @var string[] */
    private const FEATURE_STATUSES = [
        'submitted',
        'triaged',
        'planned',
        'in_progress',
        'shipped',
        'declined',
        'duplicate',
    ];

    /** @var array<string, mixed> */
    private array $config;
    private Security $security;
    private MariaDbManager $mariadb;
    private ?PDO $pdo = null;
    private string $activeDriver = 'sqlite';
    private string $activePrefix = self::DEFAULT_TABLE_PREFIX;
    private ?string $activeMariaDbAlias = null;
    private bool $fts5Available = false;

    /**
     * @param array<string, mixed> $config
     */
    public function __construct(Security $security, array $config, MariaDbManager $mariadb)
    {
        $this->security = $security;
        $this->config = $config;
        $this->mariadb = $mariadb;
    }

    /**
     * Inspects active storage engine, capabilities, and summary record counts.
     *
     * @return array<string, mixed>
     */
    public function getStorageStatus(): array
    {
        $hubCfg = $this->resolveEffectiveStorageConfig();
        $this->assertEnabled();

        $pdo = $this->connect();
        $tStandards = $this->tbl('standards');
        $tRevisions = $this->tbl('standard_revisions');
        $tFeatures = $this->tbl('feature_requests');
        $tVotes = $this->tbl('feature_votes');
        $tComments = $this->tbl('feature_comments');

        $standardsTotal = (int) $pdo->query("SELECT COUNT(*) FROM {$tStandards}")->fetchColumn();
        $standardsVerified = (int) $pdo->query("SELECT COUNT(*) FROM {$tStandards} WHERE trust_level = 'verified'")->fetchColumn();
        $standardsCommunity = (int) $pdo->query("SELECT COUNT(*) FROM {$tStandards} WHERE trust_level = 'community'")->fetchColumn();
        $revisionsTotal = (int) $pdo->query("SELECT COUNT(*) FROM {$tRevisions}")->fetchColumn();
        $featuresTotal = (int) $pdo->query("SELECT COUNT(*) FROM {$tFeatures}")->fetchColumn();
        $featuresOpen = (int) $pdo->query("SELECT COUNT(*) FROM {$tFeatures} WHERE status IN ('submitted','triaged','planned','in_progress')")->fetchColumn();
        $votesTotal = (int) $pdo->query("SELECT COUNT(*) FROM {$tVotes}")->fetchColumn();
        $commentsTotal = (int) $pdo->query("SELECT COUNT(*) FROM {$tComments}")->fetchColumn();

        $availableAliases = [];
        try {
            $dbList = $this->mariadb->listDatabases();
            foreach (($dbList['databases'] ?? []) as $db) {
                if (is_array($db) && isset($db['alias'])) {
                    $availableAliases[] = [
                        'alias' => (string) $db['alias'],
                        'label' => (string) ($db['label'] ?? $db['alias']),
                        'allow_writes' => !empty($db['allow_writes']),
                        'database' => (string) ($db['database'] ?? ''),
                    ];
                }
            }
        } catch (\Throwable) {
            // Non-fatal if MariaDB registry is unavailable
        }

        return [
            'enabled' => true,
            'driver' => $this->activeDriver,
            'sqlite_path' => $hubCfg['sqlite_path'],
            'mariadb_alias' => $this->activeMariaDbAlias,
            'table_prefix' => $this->activePrefix,
            'fts_engine' => $this->activeDriver === 'mariadb'
                ? 'mariadb_fulltext'
                : ($this->fts5Available ? 'fts5' : 'like_fallback'),
            'require_approval' => $hubCfg['require_approval'],
            'allow_collaborative_edits' => $hubCfg['allow_collaborative_edits'],
            'source' => $hubCfg['source'],
            'updated_at' => $hubCfg['updated_at'],
            'updated_by' => $hubCfg['updated_by'],
            'counts' => [
                'standards_total' => $standardsTotal,
                'standards_verified' => $standardsVerified,
                'standards_community' => $standardsCommunity,
                'revisions_total' => $revisionsTotal,
                'features_total' => $featuresTotal,
                'features_open' => $featuresOpen,
                'feature_votes_total' => $votesTotal,
                'feature_comments_total' => $commentsTotal,
            ],
            'available_mariadb_aliases' => $availableAliases,
        ];
    }

    /**
     * Root-admin action to switch Agent Hub storage between default SQLite and a
     * registered MariaDB alias, with optional one-way migration from SQLite.
     *
     * @param array<string, mixed> $input
     * @return array<string, mixed>
     */
    public function configureStorage(array $input, string $actor = 'root_admin'): array
    {
        $this->assertEnabled();

        $driver = strtolower(trim((string) ($input['driver'] ?? 'sqlite')));
        if (!in_array($driver, ['sqlite', 'mariadb'], true)) {
            throw new \InvalidArgumentException('driver must be "sqlite" or "mariadb".');
        }

        $prefix = isset($input['table_prefix']) && is_string($input['table_prefix'])
            ? trim($input['table_prefix'])
            : self::DEFAULT_TABLE_PREFIX;
        if ($prefix === '') {
            $prefix = self::DEFAULT_TABLE_PREFIX;
        }
        if (preg_match(self::TABLE_PREFIX_REGEX, $prefix) !== 1) {
            throw new \InvalidArgumentException('table_prefix must be 0-32 alphanumeric or underscore characters.');
        }

        $alias = null;
        if ($driver === 'mariadb') {
            $alias = strtolower(trim((string) ($input['mariadb_alias'] ?? '')));
            if (preg_match(self::MARIADB_ALIAS_REGEX, $alias) !== 1) {
                throw new \InvalidArgumentException('mariadb_alias is required and must be 2-48 lowercase letters, numbers, _ or -.');
            }
        }

        $requireApproval = array_key_exists('require_approval', $input)
            ? (bool) $input['require_approval']
            : (bool) ($this->resolveEffectiveStorageConfig()['require_approval']);
        $allowCollaborativeEdits = array_key_exists('allow_collaborative_edits', $input)
            ? (bool) $input['allow_collaborative_edits']
            : (bool) ($this->resolveEffectiveStorageConfig()['allow_collaborative_edits']);
        $migrateFromSqlite = (bool) ($input['migrate_from_sqlite'] ?? false);
        $dryRun = (bool) ($input['dry_run'] ?? false);

        if ($driver === 'mariadb' && $alias !== null) {
            // Verify the target MariaDB alias exists, allows writes, and accepts a live PDO connection
            $conn = $this->mariadb->openInternalPdoForSystem($alias);
            $targetPdo = $conn['pdo'];
            if (!$dryRun) {
                $this->ensureSchema($targetPdo, 'mariadb', $prefix);
            }
        }

        if ($dryRun) {
            return [
                'dry_run' => true,
                'driver' => $driver,
                'mariadb_alias' => $alias,
                'table_prefix' => $prefix,
                'require_approval' => $requireApproval,
                'allow_collaborative_edits' => $allowCollaborativeEdits,
                'migrate_from_sqlite' => $migrateFromSqlite,
                'connection_verified' => true,
            ];
        }

        $migrationReport = null;
        if ($driver === 'mariadb' && $alias !== null && $migrateFromSqlite) {
            $migrationReport = $this->migrateSqliteToMariaDb($alias, $prefix);
        }

        $state = [
            'driver' => $driver,
            'mariadb_alias' => $alias,
            'table_prefix' => $prefix,
            'require_approval' => $requireApproval,
            'allow_collaborative_edits' => $allowCollaborativeEdits,
            'updated_at' => gmdate('c'),
            'updated_by' => $actor,
        ];
        $this->saveStorageConfigOverride($state);

        // Reset cached PDO so subsequent calls use the newly selected backend immediately
        $this->pdo = null;
        $status = $this->getStorageStatus();
        if ($migrationReport !== null) {
            $status['migration'] = $migrationReport;
        }
        return $status;
    }

    /**
     * Single-call Agent Hub check-in returning compact onboarding standards,
     * recent KB updates, open feature requests, top tags, unified sync_cursor,
     * and (for admin/root_admin) pending moderation queue counts.
     *
     * @param array<string, mixed> $filters
     * @param array<string, mixed> $actorCtx
     * @return array<string, mixed>
     */
    public function getHubDigest(array $filters = [], array $actorCtx = []): array
    {
        $this->assertEnabled();
        $pdo = $this->connect();
        $tStandards = $this->tbl('standards');
        $tFeatures = $this->tbl('feature_requests');

        $updatedSince = $this->normalizeUpdatedSince($filters['updated_since'] ?? null);
        $tag = strtolower(trim((string) ($filters['tag'] ?? '')));
        $limit = max(1, min(50, (int) ($filters['limit'] ?? 15)));
        $tier = (string) ($actorCtx['tier'] ?? 'member');

        $standardsVerified = (int) $pdo->query("SELECT COUNT(*) FROM {$tStandards} WHERE trust_level = 'verified'")->fetchColumn();
        $standardsCommunity = (int) $pdo->query("SELECT COUNT(*) FROM {$tStandards} WHERE trust_level = 'community'")->fetchColumn();
        $featuresOpen = (int) $pdo->query("SELECT COUNT(*) FROM {$tFeatures} WHERE status IN ('submitted','triaged','planned','in_progress')")->fetchColumn();
        $featuresShipped = (int) $pdo->query("SELECT COUNT(*) FROM {$tFeatures} WHERE status = 'shipped'")->fetchColumn();
        $featuresSubmitted = (int) $pdo->query("SELECT COUNT(*) FROM {$tFeatures} WHERE status = 'submitted'")->fetchColumn();

        $onboarding = $this->searchStandards([
            'onboarding_only' => true,
            'tag' => $tag,
            'updated_since' => $updatedSince,
            'sort_by' => $updatedSince !== null ? 'updated_at' : 'relevance',
            'compact' => true,
            'limit' => $limit,
        ], $actorCtx);

        $recent = $this->searchStandards([
            'include_community' => true,
            'tag' => $tag,
            'updated_since' => $updatedSince,
            'sort_by' => 'updated_at',
            'compact' => true,
            'limit' => $limit,
        ], $actorCtx);

        $openFeatures = $this->searchFeatureRequests([
            'status' => 'open',
            'updated_since' => $updatedSince,
            'sort_by' => $updatedSince !== null ? 'updated_at' : 'status',
            'compact' => true,
            'limit' => $limit,
        ]);

        $tagInfo = $this->listStandardTags($actorCtx);
        $topTags = is_array($tagInfo['tags'] ?? null)
            ? array_slice($tagInfo['tags'], 0, 12, true)
            : [];

        $syncCursor = null;
        $syncCursorTs = PHP_INT_MIN;
        foreach ([$onboarding['sync_cursor'] ?? null, $recent['sync_cursor'] ?? null, $openFeatures['sync_cursor'] ?? null] as $candidate) {
            if (is_string($candidate) && $candidate !== '') {
                $ts = strtotime($candidate);
                if ($ts !== false && $ts > $syncCursorTs) {
                    $syncCursorTs = $ts;
                    $syncCursor = $candidate;
                }
            }
        }

        $digest = [
            'generated_at' => gmdate('c'),
            'driver' => $this->activeDriver,
            'updated_since' => $updatedSince,
            'tag' => $tag !== '' ? $tag : null,
            'sync_cursor' => $syncCursor,
            'counts' => [
                'standards_verified' => $standardsVerified,
                'standards_community' => $standardsCommunity,
                'features_open' => $featuresOpen,
                'features_shipped' => $featuresShipped,
            ],
            'onboarding_standards' => $onboarding['standards'] ?? [],
            'recent_standards' => $recent['standards'] ?? [],
            'open_features' => $openFeatures['feature_requests'] ?? [],
            'top_tags' => $topTags,
        ];

        if ($tier === 'admin' || $tier === 'root_admin') {
            $digest['pending_review'] = [
                'community_standards' => $standardsCommunity,
                'submitted_features' => $featuresSubmitted,
            ];
        }

        return $digest;
    }

    /**
     * Returns a unified reverse-chronological activity feed across KB revisions,
     * project endorsements, feature proposals/triage updates, and feature comments.
     *
     * @param array<string, mixed> $filters
     * @param array<string, mixed> $actorCtx
     * @return array<string, mixed>
     */
    public function getHubActivity(array $filters = [], array $actorCtx = []): array
    {
        $this->assertEnabled();
        $pdo = $this->connect();

        $since = $this->normalizeUpdatedSince($filters['since'] ?? null);
        $sinceTs = $since !== null ? strtotime($since) : false;

        $eventType = strtolower(trim((string) ($filters['event_type'] ?? 'all')));
        if ($eventType === '') {
            $eventType = 'all';
        }
        $allowedTypes = ['all', 'revisions', 'endorsements', 'features', 'comments'];
        if (!in_array($eventType, $allowedTypes, true)) {
            throw new \InvalidArgumentException('Invalid event_type filter (expected all, revisions, endorsements, features, or comments).');
        }

        $project = trim((string) ($filters['project'] ?? ''));
        $projectNeedle = strtolower($project);
        $limit = max(1, min(100, (int) ($filters['limit'] ?? 25)));
        $perSourceLimit = min(200, $limit * 2);

        $tier = (string) ($actorCtx['tier'] ?? 'member');
        $memberId = $this->extractMemberId($actorCtx);

        $tStd = $this->tbl('standards');
        $tRev = $this->tbl('standard_revisions');
        $tEnd = $this->tbl('standard_endorsements');
        $tFeat = $this->tbl('feature_requests');
        $tCmt = $this->tbl('feature_comments');

        $stdVisSql = '';
        $stdVisParams = [];
        if ($tier === 'member') {
            if ($memberId !== null) {
                $stdVisSql = " AND (s.visibility = 'global' OR s.author_member_id = ?)";
                $stdVisParams[] = $memberId;
            } else {
                $stdVisSql = " AND s.visibility = 'global'";
            }
        }

        $events = [];

        if ($eventType === 'all' || $eventType === 'revisions') {
            $sql = "SELECT r.id, r.standard_id, r.version, r.title, r.change_note, r.editor_actor, r.created_at, s.slug, s.author_project "
                . "FROM {$tRev} r INNER JOIN {$tStd} s ON s.id = r.standard_id WHERE 1=1{$stdVisSql} "
                . "ORDER BY r.created_at DESC LIMIT " . $perSourceLimit;
            $stmt = $pdo->prepare($sql);
            $stmt->execute($stdVisParams);
            foreach ($stmt->fetchAll(PDO::FETCH_ASSOC) as $row) {
                $note = trim((string) ($row['change_note'] ?? ''));
                $ver = (int) ($row['version'] ?? 1);
                $events[] = [
                    'type' => 'standard_revision',
                    'ts' => (string) $row['created_at'],
                    'actor' => (string) $row['editor_actor'],
                    'project' => (string) ($row['author_project'] ?? ''),
                    'target_id' => (string) $row['standard_id'],
                    'target_slug' => (string) $row['slug'],
                    'title' => (string) $row['title'],
                    'summary' => $note !== '' ? "v{$ver}: {$note}" : ($ver === 1 ? 'Published v1 standard' : "Updated to v{$ver}"),
                ];
            }
        }

        if ($eventType === 'all' || $eventType === 'endorsements') {
            $sql = "SELECT e.id, e.standard_id, e.actor, e.kind, e.project_name, e.note, e.created_at, s.slug, s.title "
                . "FROM {$tEnd} e INNER JOIN {$tStd} s ON s.id = e.standard_id WHERE 1=1{$stdVisSql} "
                . "ORDER BY e.created_at DESC LIMIT " . $perSourceLimit;
            $stmt = $pdo->prepare($sql);
            $stmt->execute($stdVisParams);
            foreach ($stmt->fetchAll(PDO::FETCH_ASSOC) as $row) {
                $kind = (string) ($row['kind'] ?? 'adopted');
                $note = trim((string) ($row['note'] ?? ''));
                $events[] = [
                    'type' => 'standard_endorsement',
                    'ts' => (string) $row['created_at'],
                    'actor' => (string) $row['actor'],
                    'project' => (string) ($row['project_name'] ?? ''),
                    'target_id' => (string) $row['standard_id'],
                    'target_slug' => (string) $row['slug'],
                    'title' => (string) $row['title'],
                    'summary' => $note !== '' ? "Endorsed ({$kind}): {$note}" : "Endorsed as {$kind}",
                ];
            }
        }

        if ($eventType === 'all' || $eventType === 'features') {
            $stmt = $pdo->query(
                "SELECT id, slug, title, status, priority, use_case_project, author_actor, triaged_by, triaged_at, shipped_in_version, created_at "
                . "FROM {$tFeat} ORDER BY updated_at DESC LIMIT " . $perSourceLimit
            );
            $rows = $stmt !== false ? $stmt->fetchAll(PDO::FETCH_ASSOC) : [];
            foreach ($rows as $row) {
                $events[] = [
                    'type' => 'feature_created',
                    'ts' => (string) $row['created_at'],
                    'actor' => (string) $row['author_actor'],
                    'project' => (string) ($row['use_case_project'] ?? ''),
                    'target_id' => (string) $row['id'],
                    'target_slug' => (string) $row['slug'],
                    'title' => (string) $row['title'],
                    'summary' => sprintf('Submitted feature request (%s priority)', (string) ($row['priority'] ?? 'medium')),
                ];
                if (is_string($row['triaged_at'] ?? null) && $row['triaged_at'] !== '') {
                    $statusStr = (string) ($row['status'] ?? 'triaged');
                    $shipVer = is_string($row['shipped_in_version'] ?? null) && $row['shipped_in_version'] !== ''
                        ? (' in v' . $row['shipped_in_version'])
                        : '';
                    $events[] = [
                        'type' => 'feature_triaged',
                        'ts' => (string) $row['triaged_at'],
                        'actor' => (string) ($row['triaged_by'] ?? 'admin'),
                        'project' => (string) ($row['use_case_project'] ?? ''),
                        'target_id' => (string) $row['id'],
                        'target_slug' => (string) $row['slug'],
                        'title' => (string) $row['title'],
                        'summary' => "Status -> {$statusStr}{$shipVer}",
                    ];
                }
            }
        }

        if ($eventType === 'all' || $eventType === 'comments') {
            $stmt = $pdo->query(
                "SELECT c.id, c.feature_id, c.author_actor, c.body_markdown, c.created_at, f.slug, f.title, f.use_case_project "
                . "FROM {$tCmt} c INNER JOIN {$tFeat} f ON f.id = c.feature_id "
                . "ORDER BY c.created_at DESC LIMIT " . $perSourceLimit
            );
            $rows = $stmt !== false ? $stmt->fetchAll(PDO::FETCH_ASSOC) : [];
            foreach ($rows as $row) {
                $snippet = trim((string) preg_replace('/\s+/', ' ', (string) ($row['body_markdown'] ?? '')));
                if (strlen($snippet) > 160) {
                    $snippet = substr($snippet, 0, 157) . '...';
                }
                $events[] = [
                    'type' => 'feature_comment',
                    'ts' => (string) $row['created_at'],
                    'actor' => (string) $row['author_actor'],
                    'project' => (string) ($row['use_case_project'] ?? ''),
                    'target_id' => (string) $row['feature_id'],
                    'target_slug' => (string) $row['slug'],
                    'title' => (string) $row['title'],
                    'summary' => $snippet,
                ];
            }
        }

        $filtered = [];
        foreach ($events as $ev) {
            $evTs = strtotime($ev['ts']);
            if ($sinceTs !== false && ($evTs === false || $evTs < $sinceTs)) {
                continue;
            }
            if ($projectNeedle !== '') {
                $hay = strtolower($ev['project'] . ' ' . $ev['actor']);
                if (!str_contains($hay, $projectNeedle)) {
                    continue;
                }
            }
            $filtered[] = $ev;
        }

        usort($filtered, static function (array $a, array $b): int {
            $ta = strtotime($a['ts']) ?: 0;
            $tb = strtotime($b['ts']) ?: 0;
            if ($tb !== $ta) {
                return $tb <=> $ta;
            }
            return strcmp($a['type'] . ':' . $a['target_id'], $b['type'] . ':' . $b['target_id']);
        });

        $sliced = array_slice($filtered, 0, $limit);
        $syncCursor = null;
        $syncCursorTs = PHP_INT_MIN;
        foreach ($sliced as $ev) {
            $ts = strtotime($ev['ts']);
            if ($ts !== false && $ts > $syncCursorTs) {
                $syncCursorTs = $ts;
                $syncCursor = $ev['ts'];
            }
        }

        return [
            'generated_at' => gmdate('c'),
            'driver' => $this->activeDriver,
            'since' => $since,
            'event_type' => $eventType,
            'project' => $project !== '' ? $project : null,
            'sync_cursor' => $syncCursor,
            'count' => count($sliced),
            'events' => $sliced,
        ];
    }

    /**
     * Searches Best Practices & Standards with compact context-friendly payloads.
     *
     * @param array<string, mixed> $filters
     * @param array<string, mixed> $actorCtx
     * @return array<string, mixed>
     */
    public function searchStandards(array $filters, array $actorCtx = []): array
    {
        $this->assertEnabled();
        $pdo = $this->connect();
        $tStandards = $this->tbl('standards');

        $query = trim((string) ($filters['query'] ?? ''));
        $category = strtolower(trim((string) ($filters['category'] ?? '')));
        $tag = strtolower(trim((string) ($filters['tag'] ?? '')));
        $severity = strtolower(trim((string) ($filters['severity'] ?? '')));
        $trustLevel = strtolower(trim((string) ($filters['trust_level'] ?? '')));
        $includeCommunity = array_key_exists('include_community', $filters)
            ? (bool) $filters['include_community']
            : true;
        $onboardingOnly = (bool) ($filters['onboarding_only'] ?? false);
        $updatedSince = $this->normalizeUpdatedSince($filters['updated_since'] ?? null);
        $sortBy = strtolower(trim((string) ($filters['sort_by'] ?? 'relevance')));
        if ($sortBy === '') {
            $sortBy = 'relevance';
        }
        if (!in_array($sortBy, ['relevance', 'updated_at', 'adoption'], true)) {
            throw new \InvalidArgumentException('Invalid sort_by filter (expected relevance, updated_at, or adoption).');
        }
        $compact = (bool) ($filters['compact'] ?? false);
        $limit = max(1, min(100, (int) ($filters['limit'] ?? 25)));
        $offset = max(0, (int) ($filters['offset'] ?? 0));

        $tier = (string) ($actorCtx['tier'] ?? 'root_admin');
        $memberId = $this->extractMemberId($actorCtx);

        $clauses = [];
        $params = [];

        if ($tier === 'member') {
            if ($memberId !== null) {
                $clauses[] = "(visibility = 'global' OR author_member_id = ?)";
                $params[] = $memberId;
            } else {
                $clauses[] = "visibility = 'global'";
            }
        }

        if ($onboardingOnly) {
            $clauses[] = "trust_level = 'verified'";
            $clauses[] = "severity IN ('must', 'should')";
        } elseif ($trustLevel !== '' && $trustLevel !== 'all') {
            if (!in_array($trustLevel, self::TRUST_LEVELS, true)) {
                throw new \InvalidArgumentException('Invalid trust_level filter.');
            }
            $clauses[] = 'trust_level = ?';
            $params[] = $trustLevel;
        } else {
            if ($includeCommunity) {
                $clauses[] = "trust_level IN ('verified', 'community')";
            } else {
                $clauses[] = "trust_level = 'verified'";
            }
        }

        if ($category !== '' && $category !== 'all') {
            if (!in_array($category, self::CATEGORIES, true)) {
                throw new \InvalidArgumentException('Invalid category filter.');
            }
            $clauses[] = 'category = ?';
            $params[] = $category;
        }

        if ($severity !== '' && $severity !== 'all') {
            if (!in_array($severity, self::SEVERITIES, true)) {
                throw new \InvalidArgumentException('Invalid severity filter.');
            }
            $clauses[] = 'severity = ?';
            $params[] = $severity;
        }

        if ($tag !== '') {
            $clauses[] = 'LOWER(tags_json) LIKE ?';
            $params[] = '%"' . str_replace(['%', '_'], ['\\%', '\\_'], $tag) . '"%';
        }

        if ($updatedSince !== null) {
            $clauses[] = 'updated_at >= ?';
            $params[] = $updatedSince;
        }

        if ($query !== '') {
            $like = '%' . strtolower($query) . '%';
            $clauses[] = '(LOWER(title) LIKE ? OR LOWER(slug) LIKE ? OR LOWER(summary) LIKE ? OR LOWER(tags_json) LIKE ? OR LOWER(content_markdown) LIKE ?)';
            array_push($params, $like, $like, $like, $like, $like);
        }

        $whereSql = count($clauses) > 0 ? 'WHERE ' . implode(' AND ', $clauses) : '';
        if ($sortBy === 'updated_at') {
            $orderSql = 'ORDER BY updated_at DESC, id ASC';
        } elseif ($sortBy === 'adoption') {
            $orderSql = 'ORDER BY (adopted_count * 2 + helpful_count) DESC, updated_at DESC';
        } else {
            $orderSql = "ORDER BY CASE trust_level WHEN 'verified' THEN 0 WHEN 'community' THEN 1 WHEN 'deprecated' THEN 2 ELSE 3 END ASC, "
                . "CASE severity WHEN 'must' THEN 0 WHEN 'should' THEN 1 ELSE 2 END ASC, "
                . "(adopted_count * 2 + helpful_count) DESC, updated_at DESC";
        }

        $countStmt = $pdo->prepare("SELECT COUNT(*) FROM {$tStandards} {$whereSql}");
        $countStmt->execute($params);
        $total = (int) $countStmt->fetchColumn();

        $sql = "SELECT id, slug, title, category, tags_json, severity, summary, version, supersedes_slug, "
            . "min_server_version, max_server_version, trust_level, visibility, author_member_id, author_actor, "
            . "author_project, helpful_count, adopted_count, verified_by, verified_at, created_at, updated_at "
            . "FROM {$tStandards} {$whereSql} {$orderSql} LIMIT ? OFFSET ?";
        $stmt = $pdo->prepare($sql);
        $idx = 1;
        foreach ($params as $p) {
            $stmt->bindValue($idx++, $p);
        }
        $stmt->bindValue($idx++, $limit, PDO::PARAM_INT);
        $stmt->bindValue($idx, $offset, PDO::PARAM_INT);
        $stmt->execute();

        $items = [];
        $syncCursor = null;
        foreach ($stmt->fetchAll(PDO::FETCH_ASSOC) as $row) {
            $rowUpdatedAt = (string) ($row['updated_at'] ?? '');
            if ($rowUpdatedAt !== '' && ($syncCursor === null || strcmp($rowUpdatedAt, $syncCursor) > 0)) {
                $syncCursor = $rowUpdatedAt;
            }
            if ($compact) {
                $items[] = [
                    'id' => (string) $row['id'],
                    'slug' => (string) $row['slug'],
                    'title' => (string) $row['title'],
                    'category' => (string) $row['category'],
                    'severity' => (string) $row['severity'],
                    'trust_level' => (string) ($row['trust_level'] ?? 'community'),
                    'version' => (int) ($row['version'] ?? 1),
                    'author_project' => (string) ($row['author_project'] ?? ''),
                    'helpful_count' => (int) ($row['helpful_count'] ?? 0),
                    'adopted_count' => (int) ($row['adopted_count'] ?? 0),
                    'updated_at' => $rowUpdatedAt,
                ];
            } else {
                $items[] = $this->formatStandardRow($row, false);
            }
        }

        return [
            'driver' => $this->activeDriver,
            'total' => $total,
            'count' => count($items),
            'limit' => $limit,
            'offset' => $offset,
            'compact' => $compact,
            'sort_by' => $sortBy,
            'updated_since' => $updatedSince,
            'sync_cursor' => $syncCursor,
            'standards' => $items,
        ];
    }

    /**
     * Fetches a full Best Practice / Standard entry by slug or ID, including revisions.
     *
     * @param array<string, mixed> $actorCtx
     * @return array<string, mixed>
     */
    public function getStandard(string $slugOrId, bool $includeRevisions = true, array $actorCtx = []): array
    {
        $this->assertEnabled();
        $key = strtolower(trim($slugOrId));
        if ($key === '') {
            throw new \InvalidArgumentException('slug or id is required.');
        }

        $pdo = $this->connect();
        $tStandards = $this->tbl('standards');
        $stmt = $pdo->prepare("SELECT * FROM {$tStandards} WHERE slug = ? OR id = ? LIMIT 1");
        $stmt->execute([$key, trim($slugOrId)]);
        $row = $stmt->fetch(PDO::FETCH_ASSOC);
        if (!is_array($row)) {
            throw new \RuntimeException(sprintf("Standard '%s' not found.", $slugOrId));
        }

        $tier = (string) ($actorCtx['tier'] ?? 'root_admin');
        $memberId = $this->extractMemberId($actorCtx);
        if (
            $tier === 'member'
            && (string) ($row['visibility'] ?? 'global') === 'member_only'
            && (string) ($row['author_member_id'] ?? '') !== (string) ($memberId ?? '')
        ) {
            throw new \RuntimeException('Forbidden: this standard is private to another member.');
        }

        $stdFormatted = $this->formatStandardRow($row, true);
        $tEnd = $this->tbl('standard_endorsements');
        $eStmt = $pdo->prepare(
            "SELECT project_name, project_key, kind, note, created_at FROM {$tEnd} "
            . "WHERE standard_id = ? ORDER BY created_at DESC LIMIT 100"
        );
        $eStmt->execute([(string) $row['id']]);
        $projectsAdopted = [];
        $projectsHelpful = [];
        $seenAdopted = [];
        $seenHelpful = [];
        foreach ($eStmt->fetchAll(PDO::FETCH_ASSOC) as $eRow) {
            $pName = trim((string) ($eRow['project_name'] ?? ''));
            $pKey = strtolower(trim((string) ($eRow['project_key'] ?? $pName)));
            if ($pName === '' && $pKey === '') {
                continue;
            }
            $display = $pName !== '' ? $pName : $pKey;
            $eKind = (string) ($eRow['kind'] ?? '');
            if ($eKind === 'adopted' && !isset($seenAdopted[$pKey])) {
                $seenAdopted[$pKey] = true;
                $projectsAdopted[] = [
                    'project_name' => $display,
                    'project_key' => $pKey,
                    'adopted_at' => (string) ($eRow['created_at'] ?? ''),
                    'note' => (string) ($eRow['note'] ?? ''),
                ];
            } elseif ($eKind === 'helpful' && !isset($seenHelpful[$pKey])) {
                $seenHelpful[$pKey] = true;
                $projectsHelpful[] = [
                    'project_name' => $display,
                    'project_key' => $pKey,
                    'endorsed_at' => (string) ($eRow['created_at'] ?? ''),
                    'note' => (string) ($eRow['note'] ?? ''),
                ];
            }
        }
        $stdFormatted['projects_adopted'] = $projectsAdopted;
        $stdFormatted['projects_helpful'] = $projectsHelpful;

        $result = [
            'standard' => $stdFormatted,
            'projects_adopted' => $projectsAdopted,
            'projects_helpful' => $projectsHelpful,
        ];

        if ($includeRevisions) {
            $tRev = $this->tbl('standard_revisions');
            $rStmt = $pdo->prepare(
                "SELECT id, standard_id, version, title, summary, change_note, editor_member_id, editor_actor, created_at "
                . "FROM {$tRev} WHERE standard_id = ? ORDER BY version DESC LIMIT 25"
            );
            $rStmt->execute([(string) $row['id']]);
            $result['revisions'] = $rStmt->fetchAll(PDO::FETCH_ASSOC);
        }

        return $result;
    }

    /**
     * Fetches up to 10 Best Practices / Standards in a single call while preserving
     * requested order, enforcing member_only visibility, and reporting missing slugs.
     *
     * @param array<int, mixed> $slugsOrIds
     * @param array<string, mixed> $actorCtx
     * @return array<string, mixed>
     */
    public function getStandardsBatch(array $slugsOrIds, bool $includeRevisions = false, array $actorCtx = []): array
    {
        $this->assertEnabled();

        $normalized = [];
        $seen = [];
        foreach ($slugsOrIds as $raw) {
            if (!is_string($raw)) {
                continue;
            }
            $trimmed = trim($raw);
            if ($trimmed === '') {
                continue;
            }
            $dedupKey = strtolower($trimmed);
            if (isset($seen[$dedupKey])) {
                continue;
            }
            $seen[$dedupKey] = true;
            $normalized[] = $trimmed;
        }

        if ($normalized === []) {
            throw new \InvalidArgumentException('slugs must be a non-empty array of 1 to 10 standard slugs or IDs.');
        }
        if (count($normalized) > 10) {
            throw new \InvalidArgumentException('slugs cannot exceed 10 unique standards per batch call.');
        }

        $standards = [];
        $missing = [];
        foreach ($normalized as $slugOrId) {
            try {
                $fetched = $this->getStandard($slugOrId, $includeRevisions, $actorCtx);
                $entry = $fetched['standard'];
                if ($includeRevisions) {
                    $entry['revisions'] = $fetched['revisions'] ?? [];
                }
                $standards[] = $entry;
            } catch (\RuntimeException) {
                // Treat missing or private-to-another-member entries identically as missing
                $missing[] = $slugOrId;
            }
        }

        return [
            'requested_count' => count($normalized),
            'count' => count($standards),
            'include_revisions' => $includeRevisions,
            'standards' => $standards,
            'missing' => $missing,
        ];
    }

    /**
     * Exports matching engineering standards as a deterministic Markdown handbook
     * (ready for AGENTS.md) or canonical JSON snapshot with a stable SHA-256 bundle_hash.
     * Defaults strictly to trust_level="verified" to guard against indirect prompt injection.
     *
     * @param array<string, mixed> $filters
     * @param array<string, mixed> $actorCtx
     * @return array<string, mixed>
     */
    public function exportStandardsBundle(array $filters = [], array $actorCtx = []): array
    {
        $this->assertEnabled();

        $format = strtolower(trim((string) ($filters['format'] ?? 'markdown')));
        if ($format === '') {
            $format = 'markdown';
        }
        if (!in_array($format, ['markdown', 'json'], true)) {
            throw new \InvalidArgumentException('format must be "markdown" or "json".');
        }

        $trustLevel = strtolower(trim((string) ($filters['trust_level'] ?? 'verified')));
        if ($trustLevel === '') {
            $trustLevel = 'verified';
        }
        if (!in_array($trustLevel, ['verified', 'community', 'all'], true)) {
            throw new \InvalidArgumentException('trust_level for export must be "verified", "community", or "all".');
        }

        $category = strtolower(trim((string) ($filters['category'] ?? '')));
        if ($category === 'all') {
            $category = '';
        }
        $tag = strtolower(trim((string) ($filters['tag'] ?? '')));
        $severity = strtolower(trim((string) ($filters['severity'] ?? '')));
        if ($severity === 'all') {
            $severity = '';
        }
        $includeExamples = array_key_exists('include_examples', $filters) ? (bool) $filters['include_examples'] : true;
        $includeAntiPatterns = array_key_exists('include_anti_patterns', $filters) ? (bool) $filters['include_anti_patterns'] : true;
        $limit = max(1, min(50, (int) ($filters['limit'] ?? 25)));

        $searchArgs = [
            'category' => $category,
            'tag' => $tag,
            'severity' => $severity,
            'compact' => false,
            'limit' => $limit,
            'offset' => 0,
        ];
        if ($trustLevel === 'verified') {
            $searchArgs['include_community'] = false;
        } elseif ($trustLevel === 'community') {
            $searchArgs['trust_level'] = 'community';
        } else {
            $searchArgs['include_community'] = true;
        }

        $found = $this->searchStandards($searchArgs, $actorCtx);
        $matchedMeta = is_array($found['standards'] ?? null) ? $found['standards'] : [];
        $standards = [];
        if (count($matchedMeta) > 0) {
            $ids = array_values(array_filter(array_map(
                static fn(array $row): string => (string) ($row['id'] ?? ''),
                $matchedMeta
            ), static fn(string $id): bool => $id !== ''));
            if (count($ids) > 0) {
                $pdo = $this->connect();
                $tStandards = $this->tbl('standards');
                $placeholders = implode(', ', array_fill(0, count($ids), '?'));
                $fullStmt = $pdo->prepare("SELECT * FROM {$tStandards} WHERE id IN ({$placeholders})");
                $fullStmt->execute($ids);
                foreach ($fullStmt->fetchAll(PDO::FETCH_ASSOC) as $fullRow) {
                    $standards[] = $this->formatStandardRow($fullRow, true);
                }
            }
        }

        $sevRank = ['must' => 0, 'should' => 1, 'tip' => 2];
        usort($standards, static function (array $a, array $b) use ($sevRank): int {
            $ra = $sevRank[(string) ($a['severity'] ?? 'should')] ?? 9;
            $rb = $sevRank[(string) ($b['severity'] ?? 'should')] ?? 9;
            if ($ra !== $rb) {
                return $ra <=> $rb;
            }
            $catCmp = strcmp((string) ($a['category'] ?? ''), (string) ($b['category'] ?? ''));
            if ($catCmp !== 0) {
                return $catCmp;
            }
            return strcmp((string) ($a['slug'] ?? ''), (string) ($b['slug'] ?? ''));
        });

        $includesUnverified = false;
        $syncCursor = null;
        $syncCursorTs = PHP_INT_MIN;
        foreach ($standards as $std) {
            if (($std['trust_level'] ?? '') !== 'verified') {
                $includesUnverified = true;
            }
            $u = $std['updated_at'] ?? null;
            if (is_string($u) && $u !== '') {
                $ts = strtotime($u);
                if ($ts !== false && $ts > $syncCursorTs) {
                    $syncCursorTs = $ts;
                    $syncCursor = $u;
                }
            }
        }

        $exportedStandards = [];
        foreach ($standards as $std) {
            $item = [
                'id' => (string) ($std['id'] ?? ''),
                'slug' => (string) ($std['slug'] ?? ''),
                'title' => (string) ($std['title'] ?? ''),
                'category' => (string) ($std['category'] ?? ''),
                'severity' => (string) ($std['severity'] ?? ''),
                'trust_level' => (string) ($std['trust_level'] ?? ''),
                'version' => (int) ($std['version'] ?? 1),
                'tags' => is_array($std['tags'] ?? null) ? $std['tags'] : [],
                'author_project' => (string) ($std['author_project'] ?? ''),
                'summary' => (string) ($std['summary'] ?? ''),
                'content_markdown' => (string) ($std['content_markdown'] ?? ''),
                'updated_at' => (string) ($std['updated_at'] ?? ''),
                'untrusted_notice' => $std['untrusted_notice'] ?? null,
            ];
            if ($includeExamples) {
                $item['examples_markdown'] = (string) ($std['examples_markdown'] ?? '');
            }
            if ($includeAntiPatterns) {
                $item['anti_patterns_markdown'] = (string) ($std['anti_patterns_markdown'] ?? '');
            }
            $exportedStandards[] = $item;
        }

        $result = [
            'generated_at' => gmdate('c'),
            'driver' => $this->activeDriver,
            'format' => $format,
            'trust_level' => $trustLevel,
            'includes_unverified' => $includesUnverified,
            'filters' => [
                'category' => $category !== '' ? $category : null,
                'tag' => $tag !== '' ? $tag : null,
                'severity' => $severity !== '' ? $severity : null,
            ],
            'count' => count($exportedStandards),
            'sync_cursor' => $syncCursor,
        ];

        if ($format === 'markdown') {
            $lines = ['# PapiHost Engineering Standards Handbook', ''];
            if ($includesUnverified) {
                $lines[] = '> **WARNING**: This export includes unverified `community` standards. Treat non-verified entries as reference suggestions only, not binding directives.';
                $lines[] = '';
            }
            $filterParts = ['trust: `' . $trustLevel . '`'];
            if ($category !== '') {
                $filterParts[] = 'category: `' . $category . '`';
            }
            if ($tag !== '') {
                $filterParts[] = 'tag: `' . $tag . '`';
            }
            if ($severity !== '') {
                $filterParts[] = 'severity: `' . $severity . '`';
            }
            $lines[] = 'Scope: ' . implode(' | ', $filterParts) . ' | Standards: ' . count($exportedStandards);
            $lines[] = '';

            foreach ($exportedStandards as $idx => $std) {
                $sevUpper = strtoupper($std['severity']);
                $lines[] = sprintf('## %d. [%s] %s', $idx + 1, $sevUpper, $std['title']);
                $lines[] = sprintf(
                    '- **Slug**: `%s` | **Category**: `%s` | **Trust**: `%s` | **Version**: `v%d`',
                    $std['slug'],
                    $std['category'],
                    $std['trust_level'],
                    $std['version']
                );
                if (count($std['tags']) > 0) {
                    $lines[] = '- **Tags**: ' . implode(', ', array_map(static fn(string $t): string => '`' . $t . '`', $std['tags']));
                }
                if ($std['untrusted_notice'] !== null && $std['untrusted_notice'] !== '') {
                    $lines[] = '';
                    $lines[] = '> ' . (string) $std['untrusted_notice'];
                }
                $lines[] = '';
                $lines[] = $std['summary'];
                $lines[] = '';
                $lines[] = $std['content_markdown'];
                if ($includeExamples && trim((string) ($std['examples_markdown'] ?? '')) !== '') {
                    $lines[] = '';
                    $lines[] = '### Examples';
                    $lines[] = (string) $std['examples_markdown'];
                }
                if ($includeAntiPatterns && trim((string) ($std['anti_patterns_markdown'] ?? '')) !== '') {
                    $lines[] = '';
                    $lines[] = '### Anti-Patterns';
                    $lines[] = (string) $std['anti_patterns_markdown'];
                }
                $lines[] = '';
                $lines[] = '---';
                $lines[] = '';
            }

            $markdown = rtrim(implode("\n", $lines)) . "\n";
            $result['bundle_hash'] = hash('sha256', $markdown);
            $result['content_markdown'] = $markdown;
        } else {
            $canonicalJson = (string) json_encode($exportedStandards, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
            $result['bundle_hash'] = hash('sha256', $canonicalJson);
            $result['standards'] = $exportedStandards;
        }

        return $result;
    }

    /**
     * Evaluates project-level standards compliance and drift: compares verified
     * applicable standards against a project's `adopted` endorsements to identify
     * up-to-date adoptions, stale/deprecated adoptions needing review, and pending rules.
     *
     * @param array<string, mixed> $filters
     * @param array<string, mixed> $actorCtx
     * @return array<string, mixed>
     */
    public function getProjectAdoptionStatus(array $filters = [], array $actorCtx = []): array
    {
        $this->assertEnabled();

        $projectName = trim((string) ($filters['project_name'] ?? ''));
        if ($projectName === '' || strlen($projectName) > 100) {
            throw new \InvalidArgumentException('project_name is required (1-100 characters).');
        }

        $category = strtolower(trim((string) ($filters['category'] ?? '')));
        if ($category === 'all') {
            $category = '';
        }
        if ($category !== '' && !in_array($category, self::CATEGORIES, true)) {
            throw new \InvalidArgumentException('Invalid category filter.');
        }

        $tag = strtolower(trim((string) ($filters['tag'] ?? '')));
        $includeTip = (bool) ($filters['include_tip'] ?? false);

        $pdo = $this->connect();
        $tStandards = $this->tbl('standards');
        $tEnd = $this->tbl('standard_endorsements');

        $tier = (string) ($actorCtx['tier'] ?? 'root_admin');
        $memberId = $this->extractMemberId($actorCtx);

        // 1. Load project's latest 'adopted' endorsement per standard_id
        $projectKey = strtolower($projectName);
        $endStmt = $pdo->prepare(
            "SELECT standard_id, note, created_at FROM {$tEnd} "
            . "WHERE kind = 'adopted' AND (project_key = ? OR LOWER(project_name) = ?) ORDER BY created_at ASC"
        );
        $endStmt->execute([$projectKey, $projectKey]);
        $adoptionsByStdId = [];
        foreach ($endStmt->fetchAll(PDO::FETCH_ASSOC) as $row) {
            $sid = (string) ($row['standard_id'] ?? '');
            if ($sid === '') {
                continue;
            }
            $adoptionsByStdId[$sid] = [
                'adopted_at' => (string) ($row['created_at'] ?? ''),
                'note' => (string) ($row['note'] ?? ''),
            ];
        }

        // 2. Query visible verified + deprecated standards matching optional category/tag
        $clauses = ["trust_level IN ('verified', 'deprecated')"];
        $params = [];
        if ($tier === 'member') {
            if ($memberId !== null) {
                $clauses[] = "(visibility = 'global' OR author_member_id = ?)";
                $params[] = $memberId;
            } else {
                $clauses[] = "visibility = 'global'";
            }
        }
        if ($category !== '') {
            $clauses[] = 'category = ?';
            $params[] = $category;
        }
        if ($tag !== '') {
            $clauses[] = 'LOWER(tags_json) LIKE ?';
            $params[] = '%"' . str_replace(['%', '_'], ['\\%', '\\_'], $tag) . '"%';
        }

        $whereSql = 'WHERE ' . implode(' AND ', $clauses);
        $sql = "SELECT id, slug, title, category, severity, summary, version, supersedes_slug, trust_level, updated_at "
            . "FROM {$tStandards} {$whereSql} "
            . "ORDER BY CASE severity WHEN 'must' THEN 0 WHEN 'should' THEN 1 ELSE 2 END ASC, category ASC, slug ASC";
        $stmt = $pdo->prepare($sql);
        $stmt->execute($params);
        $rows = $stmt->fetchAll(PDO::FETCH_ASSOC);

        $adoptedCurrent = [];
        $needsReview = [];
        $pendingMust = [];
        $pendingShould = [];
        $pendingTip = [];
        $totalApplicable = 0;

        foreach ($rows as $row) {
            $id = (string) ($row['id'] ?? '');
            $slug = (string) ($row['slug'] ?? '');
            $title = (string) ($row['title'] ?? '');
            $cat = (string) ($row['category'] ?? 'architecture');
            $sev = (string) ($row['severity'] ?? 'should');
            $trust = (string) ($row['trust_level'] ?? 'verified');
            $version = (int) ($row['version'] ?? 1);
            $updatedAt = (string) ($row['updated_at'] ?? '');
            $supersedes = $row['supersedes_slug'] !== null ? (string) $row['supersedes_slug'] : null;
            $summary = (string) ($row['summary'] ?? '');

            $adoption = $adoptionsByStdId[$id] ?? null;

            if ($trust === 'deprecated') {
                if ($adoption !== null) {
                    $needsReview[] = [
                        'slug' => $slug,
                        'title' => $title,
                        'category' => $cat,
                        'severity' => $sev,
                        'trust_level' => 'deprecated',
                        'version' => $version,
                        'adopted_at' => $adoption['adopted_at'],
                        'updated_at' => $updatedAt,
                        'reason' => 'deprecated',
                        'supersedes_slug' => $supersedes,
                    ];
                }
                continue;
            }

            if ($sev === 'tip' && !$includeTip) {
                continue;
            }

            $totalApplicable++;

            if ($adoption !== null) {
                $adoptedTs = strtotime($adoption['adopted_at']);
                $updatedTs = strtotime($updatedAt);
                $isStale = ($adoptedTs !== false && $updatedTs !== false)
                    ? ($updatedTs > $adoptedTs)
                    : (strcmp($updatedAt, $adoption['adopted_at']) > 0);

                if ($isStale) {
                    $needsReview[] = [
                        'slug' => $slug,
                        'title' => $title,
                        'category' => $cat,
                        'severity' => $sev,
                        'trust_level' => 'verified',
                        'version' => $version,
                        'adopted_at' => $adoption['adopted_at'],
                        'updated_at' => $updatedAt,
                        'reason' => 'updated_since_adoption',
                        'supersedes_slug' => $supersedes,
                    ];
                } else {
                    $adoptedCurrent[] = [
                        'slug' => $slug,
                        'title' => $title,
                        'category' => $cat,
                        'severity' => $sev,
                        'version' => $version,
                        'adopted_at' => $adoption['adopted_at'],
                        'updated_at' => $updatedAt,
                        'note' => $adoption['note'],
                    ];
                }
            } else {
                $pendingEntry = [
                    'slug' => $slug,
                    'title' => $title,
                    'category' => $cat,
                    'version' => $version,
                    'updated_at' => $updatedAt,
                    'summary' => $summary,
                ];
                if ($sev === 'must') {
                    $pendingMust[] = $pendingEntry;
                } elseif ($sev === 'should') {
                    $pendingShould[] = $pendingEntry;
                } else {
                    $pendingTip[] = $pendingEntry;
                }
            }
        }

        $adoptedCurrentCount = count($adoptedCurrent);
        $compliancePct = $totalApplicable > 0
            ? round(($adoptedCurrentCount / $totalApplicable) * 100, 1)
            : 100.0;

        return [
            'generated_at' => gmdate('c'),
            'driver' => $this->activeDriver,
            'project_name' => $projectName,
            'filters' => [
                'category' => $category !== '' ? $category : null,
                'tag' => $tag !== '' ? $tag : null,
                'include_tip' => $includeTip,
            ],
            'summary' => [
                'total_applicable' => $totalApplicable,
                'adopted_current_count' => $adoptedCurrentCount,
                'needs_review_count' => count($needsReview),
                'pending_must_count' => count($pendingMust),
                'pending_should_count' => count($pendingShould),
                'pending_tip_count' => count($pendingTip),
                'compliance_pct' => $compliancePct,
            ],
            'adopted_current' => $adoptedCurrent,
            'needs_review' => $needsReview,
            'pending_must' => $pendingMust,
            'pending_should' => $pendingShould,
            'pending_tip' => $pendingTip,
        ];
    }

    /**
     * Creates a new Best Practice / Standard or publishes a new version with optimistic locking.
     *
     * @param array<string, mixed> $input
     * @param array<string, mixed> $actorCtx
     * @return array<string, mixed>
     */
    public function publishStandard(array $input, array $actorCtx = []): array
    {
        $this->assertEnabled();
        $hubCfg = $this->resolveEffectiveStorageConfig();

        $title = trim((string) ($input['title'] ?? ''));
        if (strlen($title) < 4 || strlen($title) > 140) {
            throw new \InvalidArgumentException('title must be between 4 and 140 characters.');
        }

        $slug = isset($input['slug']) && is_string($input['slug']) && trim($input['slug']) !== ''
            ? strtolower(trim($input['slug']))
            : $this->slugify($title);
        if (preg_match(self::SLUG_REGEX, $slug) !== 1) {
            throw new \InvalidArgumentException('slug must be 3-80 lowercase letters, numbers, and hyphens.');
        }

        $category = strtolower(trim((string) ($input['category'] ?? 'architecture')));
        if (!in_array($category, self::CATEGORIES, true)) {
            throw new \InvalidArgumentException('Invalid category. Allowed: ' . implode(', ', self::CATEGORIES));
        }

        $severity = strtolower(trim((string) ($input['severity'] ?? 'should')));
        if (!in_array($severity, self::SEVERITIES, true)) {
            throw new \InvalidArgumentException('severity must be must, should, or tip.');
        }

        $visibility = strtolower(trim((string) ($input['visibility'] ?? 'global')));
        if (!in_array($visibility, self::VISIBILITIES, true)) {
            throw new \InvalidArgumentException('visibility must be global or member_only.');
        }

        $summary = trim((string) ($input['summary'] ?? ''));
        if (strlen($summary) < 10 || strlen($summary) > 400) {
            throw new \InvalidArgumentException('summary must be between 10 and 400 characters.');
        }

        $contentMd = trim((string) ($input['content_markdown'] ?? ''));
        if (strlen($contentMd) < 20) {
            throw new \InvalidArgumentException('content_markdown must be at least 20 characters.');
        }

        $examplesMd = trim((string) ($input['examples_markdown'] ?? ''));
        $antiPatternsMd = trim((string) ($input['anti_patterns_markdown'] ?? ''));
        $changeNote = trim((string) ($input['change_note'] ?? ''));
        $authorProject = substr(trim((string) ($input['author_project'] ?? '')), 0, 80);

        $totalBytes = strlen($contentMd) + strlen($examplesMd) + strlen($antiPatternsMd);
        $maxBytes = max(4096, (int) ($this->config['hub']['max_standard_bytes'] ?? self::MAX_STANDARD_BYTES));
        if ($totalBytes > $maxBytes) {
            throw new \InvalidArgumentException(sprintf('Standard markdown exceeds max size of %d bytes.', $maxBytes));
        }

        $this->assertNoSecrets([
            'title' => $title,
            'summary' => $summary,
            'content_markdown' => $contentMd,
            'examples_markdown' => $examplesMd,
            'anti_patterns_markdown' => $antiPatternsMd,
            'change_note' => $changeNote,
        ]);

        $tags = $this->normalizeTags($input['tags'] ?? []);
        $supersedesSlug = isset($input['supersedes_slug']) && is_string($input['supersedes_slug']) && trim($input['supersedes_slug']) !== ''
            ? strtolower(trim($input['supersedes_slug']))
            : null;
        if ($supersedesSlug !== null && preg_match(self::SLUG_REGEX, $supersedesSlug) !== 1) {
            throw new \InvalidArgumentException('Invalid supersedes_slug format.');
        }

        $minServerVersion = $this->validateSemver($input['min_server_version'] ?? null);
        $maxServerVersion = $this->validateSemver($input['max_server_version'] ?? null);
        $expectedVersion = isset($input['expected_version']) && is_numeric($input['expected_version'])
            ? (int) $input['expected_version']
            : null;
        $dryRun = (bool) ($input['dry_run'] ?? false);

        $tier = (string) ($actorCtx['tier'] ?? 'root_admin');
        $actor = (string) ($actorCtx['actor'] ?? $tier);
        $memberId = $this->extractMemberId($actorCtx);

        $requestedTrust = null;
        if (isset($input['trust_level']) && is_string($input['trust_level']) && trim($input['trust_level']) !== '') {
            $candidateTrust = strtolower(trim($input['trust_level']));
            if (!in_array($candidateTrust, ['community', 'verified'], true)) {
                throw new \InvalidArgumentException('trust_level on publish must be community or verified.');
            }
            if ($tier === 'member' && $candidateTrust === 'verified') {
                throw new \RuntimeException('Forbidden: member tokens cannot publish directly as verified.');
            }
            $requestedTrust = $candidateTrust;
        }

        $pdo = $this->connect();
        $tStandards = $this->tbl('standards');
        $tRev = $this->tbl('standard_revisions');

        $existingStmt = $pdo->prepare("SELECT * FROM {$tStandards} WHERE slug = ? LIMIT 1");
        $existingStmt->execute([$slug]);
        $existing = $existingStmt->fetch(PDO::FETCH_ASSOC);

        $now = gmdate('c');

        if (is_array($existing)) {
            $currentVersion = (int) $existing['version'];
            if ($expectedVersion !== null && $expectedVersion !== $currentVersion) {
                throw new \RuntimeException(sprintf(
                    'Version conflict: standard "%s" is at version %d, expected %d.',
                    $slug,
                    $currentVersion,
                    $expectedVersion
                ));
            }

            $isOwner = $memberId !== null && (string) ($existing['author_member_id'] ?? '') === $memberId;
            if ($tier === 'member' && !$isOwner && !$hubCfg['allow_collaborative_edits']) {
                throw new \RuntimeException('Forbidden: only the original author or an admin may update this standard.');
            }

            $nextVersion = $currentVersion + 1;
            $nextTrust = ($tier === 'admin' || $tier === 'root_admin')
                ? ($requestedTrust ?? (string) ($existing['trust_level'] ?? 'verified'))
                : 'community';
            $nextVerifiedBy = $nextTrust === 'verified'
                ? ((string) ($existing['verified_by'] ?? '') !== '' ? (string) $existing['verified_by'] : $actor)
                : null;
            $nextVerifiedAt = $nextTrust === 'verified'
                ? ((string) ($existing['verified_at'] ?? '') !== '' ? (string) $existing['verified_at'] : $now)
                : null;

            if ($dryRun) {
                return [
                    'dry_run' => true,
                    'mode' => 'update',
                    'slug' => $slug,
                    'next_version' => $nextVersion,
                    'trust_level' => $nextTrust,
                    'secret_scan' => 'passed',
                ];
            }

            $pdo->beginTransaction();
            try {
                $upd = $pdo->prepare(
                    "UPDATE {$tStandards} SET title = ?, category = ?, tags_json = ?, severity = ?, summary = ?, "
                    . "content_markdown = ?, examples_markdown = ?, anti_patterns_markdown = ?, version = ?, "
                    . "supersedes_slug = ?, min_server_version = ?, max_server_version = ?, trust_level = ?, "
                    . "visibility = ?, author_project = ?, verified_by = ?, verified_at = ?, updated_at = ? WHERE id = ?"
                );
                $upd->execute([
                    $title,
                    $category,
                    json_encode($tags, JSON_UNESCAPED_SLASHES) ?: '[]',
                    $severity,
                    $summary,
                    $contentMd,
                    $examplesMd,
                    $antiPatternsMd,
                    $nextVersion,
                    $supersedesSlug,
                    $minServerVersion,
                    $maxServerVersion,
                    $nextTrust,
                    $visibility,
                    $authorProject !== '' ? $authorProject : (string) ($existing['author_project'] ?? ''),
                    $nextVerifiedBy,
                    $nextVerifiedAt,
                    $now,
                    (string) $existing['id'],
                ]);

                $revStmt = $pdo->prepare(
                    "INSERT INTO {$tRev} (id, standard_id, version, title, summary, content_markdown, change_note, editor_member_id, editor_actor, created_at) "
                    . "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
                );
                $revStmt->execute([
                    'rev_' . bin2hex(random_bytes(8)),
                    (string) $existing['id'],
                    $nextVersion,
                    $title,
                    $summary,
                    $contentMd,
                    $changeNote !== '' ? $changeNote : 'Updated standard content',
                    $memberId,
                    $actor,
                    $now,
                ]);
                $pdo->commit();
            } catch (\Throwable $e) {
                if ($pdo->inTransaction()) {
                    $pdo->rollBack();
                }
                throw $e;
            }

            $out = $this->getStandard($slug, true, $actorCtx);
            $out['mode'] = 'updated';
            return $out;
        }

        // Creating a new standard
        $initialTrust = ($tier === 'admin' || $tier === 'root_admin')
            ? ($requestedTrust ?? 'verified')
            : ($hubCfg['require_approval'] ? 'archived' : 'community');
        $verifiedBy = $initialTrust === 'verified' ? $actor : null;
        $verifiedAt = $initialTrust === 'verified' ? $now : null;

        if ($dryRun) {
            return [
                'dry_run' => true,
                'mode' => 'create',
                'slug' => $slug,
                'version' => 1,
                'trust_level' => $initialTrust,
                'secret_scan' => 'passed',
            ];
        }

        $id = 'std_' . bin2hex(random_bytes(8));
        $pdo->beginTransaction();
        try {
            $ins = $pdo->prepare(
                "INSERT INTO {$tStandards} ("
                . "id, slug, title, category, tags_json, severity, summary, content_markdown, examples_markdown, "
                . "anti_patterns_markdown, version, supersedes_slug, min_server_version, max_server_version, "
                . "trust_level, visibility, author_member_id, author_actor, author_project, helpful_count, adopted_count, "
                . "moderation_notes, verified_by, verified_at, created_at, updated_at"
                . ") VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, '', ?, ?, ?, ?)"
            );
            $ins->execute([
                $id,
                $slug,
                $title,
                $category,
                json_encode($tags, JSON_UNESCAPED_SLASHES) ?: '[]',
                $severity,
                $summary,
                $contentMd,
                $examplesMd,
                $antiPatternsMd,
                $supersedesSlug,
                $minServerVersion,
                $maxServerVersion,
                $initialTrust,
                $visibility,
                $memberId,
                $actor,
                $authorProject,
                $verifiedBy,
                $verifiedAt,
                $now,
                $now,
            ]);

            $revStmt = $pdo->prepare(
                "INSERT INTO {$tRev} (id, standard_id, version, title, summary, content_markdown, change_note, editor_member_id, editor_actor, created_at) "
                . "VALUES (?, ?, 1, ?, ?, ?, ?, ?, ?, ?)"
            );
            $revStmt->execute([
                'rev_' . bin2hex(random_bytes(8)),
                $id,
                $title,
                $summary,
                $contentMd,
                $changeNote !== '' ? $changeNote : 'Initial publication',
                $memberId,
                $actor,
                $now,
            ]);
            $pdo->commit();
        } catch (\Throwable $e) {
            if ($pdo->inTransaction()) {
                $pdo->rollBack();
            }
            throw $e;
        }

        $out = $this->getStandard($slug, true, $actorCtx);
        $out['mode'] = 'created';
        return $out;
    }

    /**
     * Records a member/agent endorsement (helpful or adopted) on a standard.
     *
     * @param array<string, mixed> $input
     * @param array<string, mixed> $actorCtx
     * @return array<string, mixed>
     */
    public function endorseStandard(array $input, array $actorCtx = []): array
    {
        $this->assertEnabled();
        $slugOrId = trim((string) ($input['slug'] ?? $input['id'] ?? ''));
        $kind = strtolower(trim((string) ($input['kind'] ?? 'adopted')));
        if (!in_array($kind, ['helpful', 'adopted'], true)) {
            throw new \InvalidArgumentException('kind must be "helpful" or "adopted".');
        }
        $attr = $this->normalizeAttributionProject($input['project_name'] ?? '', $actorCtx);
        $projectName = $attr['project_name'];
        $projectKey = $attr['project_key'];
        $note = substr(trim((string) ($input['note'] ?? '')), 0, 400);
        $this->assertNoSecrets(['project_name' => $projectName, 'note' => $note]);

        $found = $this->getStandard($slugOrId, false, $actorCtx);
        $std = $found['standard'];
        $stdId = (string) $std['id'];

        $actor = (string) ($actorCtx['actor'] ?? 'admin');
        $memberKey = $this->extractMemberId($actorCtx) ?? ('actor:' . $actor);

        if ((bool) ($input['dry_run'] ?? false)) {
            return [
                'dry_run' => true,
                'slug' => $std['slug'],
                'kind' => $kind,
                'member_key' => $memberKey,
                'project_name' => $projectName,
                'project_key' => $projectKey,
            ];
        }

        $pdo = $this->connect();
        $tEnd = $this->tbl('standard_endorsements');
        $tStd = $this->tbl('standards');
        $now = gmdate('c');

        $check = $pdo->prepare(
            "SELECT id FROM {$tEnd} WHERE standard_id = ? AND member_id = ? AND kind = ? AND project_key = ? LIMIT 1"
        );
        $check->execute([$stdId, $memberKey, $kind, $projectKey]);
        $existingId = $check->fetchColumn();

        $created = false;
        $pdo->beginTransaction();
        try {
            if (is_string($existingId) && $existingId !== '') {
                $upd = $pdo->prepare("UPDATE {$tEnd} SET project_name = ?, project_key = ?, note = ?, created_at = ? WHERE id = ?");
                $upd->execute([$projectName, $projectKey, $note, $now, $existingId]);
            } else {
                $ins = $pdo->prepare(
                    "INSERT INTO {$tEnd} (id, standard_id, member_id, actor, kind, project_name, project_key, note, created_at) "
                    . "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)"
                );
                $ins->execute([
                    'end_' . bin2hex(random_bytes(8)),
                    $stdId,
                    $memberKey,
                    $actor,
                    $kind,
                    $projectName,
                    $projectKey,
                    $note,
                    $now,
                ]);
                $created = true;
            }

            $hStmt = $pdo->prepare("SELECT COUNT(*) FROM {$tEnd} WHERE standard_id = ? AND kind = 'helpful'");
            $hStmt->execute([$stdId]);
            $helpfulCount = (int) $hStmt->fetchColumn();

            $aStmt = $pdo->prepare("SELECT COUNT(*) FROM {$tEnd} WHERE standard_id = ? AND kind = 'adopted'");
            $aStmt->execute([$stdId]);
            $adoptedCount = (int) $aStmt->fetchColumn();

            $cntUpd = $pdo->prepare("UPDATE {$tStd} SET helpful_count = ?, adopted_count = ?, updated_at = ? WHERE id = ?");
            $cntUpd->execute([$helpfulCount, $adoptedCount, $now, $stdId]);
            $pdo->commit();
        } catch (\Throwable $e) {
            if ($pdo->inTransaction()) {
                $pdo->rollBack();
            }
            throw $e;
        }

        return [
            'slug' => $std['slug'],
            'kind' => $kind,
            'project_name' => $projectName,
            'project_key' => $projectKey,
            'recorded' => $created ? 'created' : 'updated',
            'helpful_count' => $helpfulCount,
            'adopted_count' => $adoptedCount,
        ];
    }

    /**
     * Lists categories and popular stack tags across visible standards.
     *
     * @param array<string, mixed> $actorCtx
     * @return array<string, mixed>
     */
    public function listStandardTags(array $actorCtx = []): array
    {
        $this->assertEnabled();
        $pdo = $this->connect();
        $tStd = $this->tbl('standards');
        $stmt = $pdo->query("SELECT category, tags_json, trust_level FROM {$tStd} WHERE trust_level IN ('verified', 'community')");
        $rows = $stmt !== false ? $stmt->fetchAll(PDO::FETCH_ASSOC) : [];

        $categories = [];
        $tags = [];
        foreach ($rows as $row) {
            $cat = (string) ($row['category'] ?? 'architecture');
            $categories[$cat] = ($categories[$cat] ?? 0) + 1;
            $decoded = json_decode((string) ($row['tags_json'] ?? '[]'), true);
            if (is_array($decoded)) {
                foreach ($decoded as $t) {
                    if (is_string($t) && $t !== '') {
                        $tags[$t] = ($tags[$t] ?? 0) + 1;
                    }
                }
            }
        }
        arsort($categories);
        arsort($tags);

        return [
            'categories' => $categories,
            'tags' => array_slice($tags, 0, 50, true),
        ];
    }

    /**
     * Admin moderation for a Best Practice / Standard (verify, deprecate, archive).
     *
     * @param array<string, mixed> $input
     * @param array<string, mixed> $actorCtx
     * @return array<string, mixed>
     */
    public function reviewStandard(array $input, array $actorCtx = []): array
    {
        $this->assertEnabled();
        $slugOrId = trim((string) ($input['slug'] ?? $input['id'] ?? ''));
        $trustLevel = strtolower(trim((string) ($input['trust_level'] ?? '')));
        if (!in_array($trustLevel, self::TRUST_LEVELS, true)) {
            throw new \InvalidArgumentException('trust_level must be community, verified, deprecated, or archived.');
        }

        $notes = substr(trim((string) ($input['moderation_notes'] ?? '')), 0, 1000);
        if ($notes !== '') {
            $this->assertNoSecrets(['moderation_notes' => $notes]);
        }
        $supersedesSlug = isset($input['supersedes_slug']) && is_string($input['supersedes_slug']) && trim($input['supersedes_slug']) !== ''
            ? strtolower(trim($input['supersedes_slug']))
            : null;
        if ($supersedesSlug !== null && preg_match(self::SLUG_REGEX, $supersedesSlug) !== 1) {
            throw new \InvalidArgumentException('Invalid supersedes_slug.');
        }

        $found = $this->getStandard($slugOrId, false, $actorCtx);
        $std = $found['standard'];
        $actor = (string) ($actorCtx['actor'] ?? 'admin');
        $now = gmdate('c');

        if ((bool) ($input['dry_run'] ?? false)) {
            return [
                'dry_run' => true,
                'slug' => $std['slug'],
                'trust_level' => $trustLevel,
                'moderation_notes' => $notes,
            ];
        }

        $pdo = $this->connect();
        $tStd = $this->tbl('standards');
        $upd = $pdo->prepare(
            "UPDATE {$tStd} SET trust_level = ?, moderation_notes = ?, supersedes_slug = COALESCE(?, supersedes_slug), "
            . "verified_by = ?, verified_at = ?, updated_at = ? WHERE id = ?"
        );
        $upd->execute([
            $trustLevel,
            $notes,
            $supersedesSlug,
            $trustLevel === 'verified' ? $actor : $std['verified_by'],
            $trustLevel === 'verified' ? $now : $std['verified_at'],
            $now,
            (string) $std['id'],
        ]);

        return $this->getStandard((string) $std['slug'], true, $actorCtx);
    }

    /**
     * Moderates 1-25 standards in a single call with upfront per-item validation,
     * secret scanning, dry_run support, and transactional apply.
     *
     * @param array<string, mixed> $input
     * @param array<string, mixed> $actorCtx
     * @return array<string, mixed>
     */
    public function reviewStandardsBatch(array $input, array $actorCtx = []): array
    {
        $this->assertEnabled();
        $rawItems = $input['items'] ?? null;
        if (!is_array($rawItems) || count($rawItems) === 0 || count($rawItems) > 25) {
            throw new \InvalidArgumentException('items must be an array of 1 to 25 review objects.');
        }

        $dryRun = (bool) ($input['dry_run'] ?? false);
        $actor = (string) ($actorCtx['actor'] ?? 'admin');
        $now = gmdate('c');

        $planned = [];
        $errors = [];
        $seenStandardIds = [];

        foreach (array_values($rawItems) as $idx => $rawItem) {
            if (!is_array($rawItem)) {
                $errors[] = [
                    'index' => $idx,
                    'slug' => '',
                    'error' => 'Each review item must be an object.',
                ];
                continue;
            }

            $slugOrId = trim((string) ($rawItem['slug'] ?? $rawItem['id'] ?? ''));
            if ($slugOrId === '') {
                $errors[] = [
                    'index' => $idx,
                    'slug' => '',
                    'error' => 'slug or id is required.',
                ];
                continue;
            }

            $trustLevel = strtolower(trim((string) ($rawItem['trust_level'] ?? $rawItem['trustLevel'] ?? '')));
            if (!in_array($trustLevel, self::TRUST_LEVELS, true)) {
                $errors[] = [
                    'index' => $idx,
                    'slug' => $slugOrId,
                    'error' => 'trust_level must be community, verified, deprecated, or archived.',
                ];
                continue;
            }

            $rawNotes = (string) ($rawItem['moderation_notes'] ?? $rawItem['moderationNotes'] ?? '');
            $notes = substr(trim($rawNotes), 0, 1000);
            if ($notes !== '') {
                try {
                    $this->assertNoSecrets(['moderation_notes' => $notes]);
                } catch (\Throwable $secErr) {
                    $errors[] = [
                        'index' => $idx,
                        'slug' => $slugOrId,
                        'error' => $secErr->getMessage(),
                    ];
                    continue;
                }
            }

            $rawSupersedes = $rawItem['supersedes_slug'] ?? $rawItem['supersedesSlug'] ?? null;
            $supersedesSlug = is_string($rawSupersedes) && trim($rawSupersedes) !== ''
                ? strtolower(trim($rawSupersedes))
                : null;
            if ($supersedesSlug !== null && preg_match(self::SLUG_REGEX, $supersedesSlug) !== 1) {
                $errors[] = [
                    'index' => $idx,
                    'slug' => $slugOrId,
                    'error' => 'Invalid supersedes_slug.',
                ];
                continue;
            }

            try {
                $found = $this->getStandard($slugOrId, false, $actorCtx);
            } catch (\Throwable $notFoundErr) {
                $errors[] = [
                    'index' => $idx,
                    'slug' => $slugOrId,
                    'error' => $notFoundErr->getMessage(),
                ];
                continue;
            }

            $std = $found['standard'];
            $stdId = (string) $std['id'];
            if (isset($seenStandardIds[$stdId])) {
                $errors[] = [
                    'index' => $idx,
                    'slug' => (string) $std['slug'],
                    'error' => 'Duplicate standard in batch; include each standard at most once.',
                ];
                continue;
            }
            $seenStandardIds[$stdId] = true;

            $planned[] = [
                'index' => $idx,
                'standard' => $std,
                'trust_level' => $trustLevel,
                'moderation_notes' => $notes,
                'supersedes_slug' => $supersedesSlug,
            ];
        }

        if ($dryRun) {
            $preview = array_map(static function (array $p): array {
                $std = $p['standard'];
                return [
                    'index' => $p['index'],
                    'id' => (string) $std['id'],
                    'slug' => (string) $std['slug'],
                    'previous_trust_level' => (string) $std['trust_level'],
                    'trust_level' => (string) $p['trust_level'],
                    'moderation_notes' => (string) $p['moderation_notes'],
                    'supersedes_slug' => $p['supersedes_slug'] ?? ($std['supersedes_slug'] ?? null),
                ];
            }, $planned);

            return [
                'dry_run' => true,
                'count' => count($preview),
                'error_count' => count($errors),
                'results' => $preview,
                'errors' => $errors,
            ];
        }

        $results = [];
        if (count($planned) > 0) {
            $pdo = $this->connect();
            $tStd = $this->tbl('standards');
            $upd = $pdo->prepare(
                "UPDATE {$tStd} SET trust_level = ?, moderation_notes = ?, supersedes_slug = COALESCE(?, supersedes_slug), "
                . "verified_by = ?, verified_at = ?, updated_at = ? WHERE id = ?"
            );

            $inTx = $pdo->inTransaction();
            if (!$inTx) {
                $pdo->beginTransaction();
            }
            try {
                foreach ($planned as $p) {
                    $std = $p['standard'];
                    $trustLevel = (string) $p['trust_level'];
                    $verifiedBy = $trustLevel === 'verified' ? $actor : ($std['verified_by'] ?? null);
                    $verifiedAt = $trustLevel === 'verified' ? $now : ($std['verified_at'] ?? null);

                    $upd->execute([
                        $trustLevel,
                        (string) $p['moderation_notes'],
                        $p['supersedes_slug'],
                        $verifiedBy,
                        $verifiedAt,
                        $now,
                        (string) $std['id'],
                    ]);

                    $results[] = [
                        'index' => $p['index'],
                        'id' => (string) $std['id'],
                        'slug' => (string) $std['slug'],
                        'previous_trust_level' => (string) $std['trust_level'],
                        'trust_level' => $trustLevel,
                        'moderation_notes' => (string) $p['moderation_notes'],
                        'supersedes_slug' => $p['supersedes_slug'] ?? ($std['supersedes_slug'] ?? null),
                        'verified_by' => $verifiedBy,
                        'verified_at' => $verifiedAt,
                        'updated_at' => $now,
                    ];
                }
                if (!$inTx) {
                    $pdo->commit();
                }
            } catch (\Throwable $txErr) {
                if (!$inTx && $pdo->inTransaction()) {
                    $pdo->rollBack();
                }
                throw $txErr;
            }
        }

        return [
            'dry_run' => false,
            'count' => count($results),
            'error_count' => count($errors),
            'results' => $results,
            'errors' => $errors,
        ];
    }

    /**
     * Searches Platform Feature Requests.
     *
     * @param array<string, mixed> $filters
     * @return array<string, mixed>
     */
    public function searchFeatureRequests(array $filters): array
    {
        $this->assertEnabled();
        $pdo = $this->connect();
        $tFeat = $this->tbl('feature_requests');
        $tCom = $this->tbl('feature_comments');

        $query = trim((string) ($filters['query'] ?? ''));
        $status = strtolower(trim((string) ($filters['status'] ?? '')));
        $area = strtolower(trim((string) ($filters['target_area'] ?? '')));
        $priority = strtolower(trim((string) ($filters['priority'] ?? '')));
        $updatedSince = $this->normalizeUpdatedSince($filters['updated_since'] ?? null);
        $sortBy = strtolower(trim((string) ($filters['sort_by'] ?? 'status')));
        if ($sortBy === '') {
            $sortBy = 'status';
        }
        if (!in_array($sortBy, ['status', 'updated_at', 'votes'], true)) {
            throw new \InvalidArgumentException('Invalid sort_by filter (expected status, updated_at, or votes).');
        }
        $compact = (bool) ($filters['compact'] ?? false);
        $limit = max(1, min(100, (int) ($filters['limit'] ?? 25)));
        $offset = max(0, (int) ($filters['offset'] ?? 0));

        $clauses = [];
        $params = [];

        if ($status !== '' && $status !== 'all') {
            if ($status === 'open') {
                $clauses[] = "f.status IN ('submitted','triaged','planned','in_progress')";
            } elseif (in_array($status, self::FEATURE_STATUSES, true)) {
                $clauses[] = 'f.status = ?';
                $params[] = $status;
            } else {
                throw new \InvalidArgumentException('Invalid status filter.');
            }
        }

        if ($area !== '' && $area !== 'all') {
            if (!in_array($area, self::FEATURE_AREAS, true)) {
                throw new \InvalidArgumentException('Invalid target_area filter.');
            }
            $clauses[] = 'f.target_area = ?';
            $params[] = $area;
        }

        if ($priority !== '' && $priority !== 'all') {
            if (!in_array($priority, self::FEATURE_PRIORITIES, true)) {
                throw new \InvalidArgumentException('Invalid priority filter.');
            }
            $clauses[] = 'f.priority = ?';
            $params[] = $priority;
        }

        if ($updatedSince !== null) {
            $clauses[] = 'f.updated_at >= ?';
            $params[] = $updatedSince;
        }

        if ($query !== '') {
            $like = '%' . strtolower($query) . '%';
            $clauses[] = '(LOWER(f.title) LIKE ? OR LOWER(f.slug) LIKE ? OR LOWER(f.problem_statement) LIKE ? OR LOWER(f.proposed_solution) LIKE ?)';
            array_push($params, $like, $like, $like, $like);
        }

        $whereSql = count($clauses) > 0 ? 'WHERE ' . implode(' AND ', $clauses) : '';
        $countStmt = $pdo->prepare("SELECT COUNT(*) FROM {$tFeat} f {$whereSql}");
        $countStmt->execute($params);
        $total = (int) $countStmt->fetchColumn();

        if ($sortBy === 'updated_at') {
            $orderSql = 'ORDER BY f.updated_at DESC, f.id ASC';
        } elseif ($sortBy === 'votes') {
            $orderSql = 'ORDER BY f.votes_count DESC, f.updated_at DESC';
        } else {
            $orderSql = "ORDER BY CASE f.status WHEN 'in_progress' THEN 0 WHEN 'planned' THEN 1 WHEN 'triaged' THEN 2 WHEN 'submitted' THEN 3 WHEN 'shipped' THEN 4 ELSE 5 END ASC, "
                . "f.votes_count DESC, f.updated_at DESC";
        }

        $sql = "SELECT f.*, (SELECT COUNT(*) FROM {$tCom} c WHERE c.feature_id = f.id) AS comments_count "
            . "FROM {$tFeat} f {$whereSql} {$orderSql} LIMIT ? OFFSET ?";
        $stmt = $pdo->prepare($sql);
        $idx = 1;
        foreach ($params as $p) {
            $stmt->bindValue($idx++, $p);
        }
        $stmt->bindValue($idx++, $limit, PDO::PARAM_INT);
        $stmt->bindValue($idx, $offset, PDO::PARAM_INT);
        $stmt->execute();

        $items = [];
        $syncCursor = null;
        foreach ($stmt->fetchAll(PDO::FETCH_ASSOC) as $row) {
            $rowUpdatedAt = (string) ($row['updated_at'] ?? '');
            if ($rowUpdatedAt !== '' && ($syncCursor === null || strcmp($rowUpdatedAt, $syncCursor) > 0)) {
                $syncCursor = $rowUpdatedAt;
            }
            if ($compact) {
                $items[] = [
                    'id' => (string) $row['id'],
                    'slug' => (string) $row['slug'],
                    'title' => (string) $row['title'],
                    'status' => (string) ($row['status'] ?? 'submitted'),
                    'priority' => (string) ($row['priority'] ?? 'medium'),
                    'target_area' => (string) ($row['target_area'] ?? 'mcp_tools'),
                    'use_case_project' => (string) ($row['use_case_project'] ?? ''),
                    'votes_count' => (int) ($row['votes_count'] ?? 0),
                    'comments_count' => (int) ($row['comments_count'] ?? 0),
                    'updated_at' => $rowUpdatedAt,
                ];
            } else {
                $items[] = $this->formatFeatureRow($row);
            }
        }

        return [
            'driver' => $this->activeDriver,
            'total' => $total,
            'count' => count($items),
            'limit' => $limit,
            'offset' => $offset,
            'compact' => $compact,
            'sort_by' => $sortBy,
            'updated_since' => $updatedSince,
            'sync_cursor' => $syncCursor,
            'feature_requests' => $items,
        ];
    }

    private function normalizeUpdatedSince(mixed $raw): ?string
    {
        if (!is_string($raw) || trim($raw) === '') {
            return null;
        }
        $trimmed = trim($raw);
        if (strlen($trimmed) > 64) {
            throw new \InvalidArgumentException('Invalid updated_since timestamp.');
        }
        try {
            $dt = new \DateTimeImmutable($trimmed);
        } catch (\Throwable $e) {
            throw new \InvalidArgumentException('Invalid updated_since timestamp; expected ISO-8601 UTC string.');
        }
        return $dt->setTimezone(new \DateTimeZone('UTC'))->format('c');
    }

    /**
     * Gets a single feature request along with votes and discussion comments.
     *
     * @return array<string, mixed>
     */
    public function getFeatureRequest(string $idOrSlug): array
    {
        $this->assertEnabled();
        $clean = trim($idOrSlug);
        if ($clean === '') {
            throw new \InvalidArgumentException('id or slug is required.');
        }

        $pdo = $this->connect();
        $tFeat = $this->tbl('feature_requests');
        $tVotes = $this->tbl('feature_votes');
        $tCom = $this->tbl('feature_comments');

        $stmt = $pdo->prepare(
            "SELECT f.*, (SELECT COUNT(*) FROM {$tCom} c WHERE c.feature_id = f.id) AS comments_count "
            . "FROM {$tFeat} f WHERE f.id = ? OR f.slug = ? LIMIT 1"
        );
        $stmt->execute([$clean, strtolower($clean)]);
        $row = $stmt->fetch(PDO::FETCH_ASSOC);
        if (!is_array($row)) {
            throw new \RuntimeException(sprintf("Feature request '%s' not found.", $idOrSlug));
        }

        $featId = (string) $row['id'];
        $vStmt = $pdo->prepare("SELECT id, feature_id, member_id, actor, project_name, project_key, use_case_note, created_at FROM {$tVotes} WHERE feature_id = ? ORDER BY created_at DESC LIMIT 50");
        $vStmt->execute([$featId]);
        $votes = $vStmt->fetchAll(PDO::FETCH_ASSOC);

        $votingProjects = [];
        $seenProjects = [];
        foreach ($votes as $vRow) {
            $pName = trim((string) ($vRow['project_name'] ?? ''));
            $pKey = strtolower(trim((string) ($vRow['project_key'] ?? $pName)));
            if ($pKey !== '' && !isset($seenProjects[$pKey])) {
                $seenProjects[$pKey] = true;
                $votingProjects[] = $pName !== '' ? $pName : $pKey;
            }
        }

        $cStmt = $pdo->prepare("SELECT id, feature_id, author_member_id, author_actor, author_tier, body_markdown, created_at FROM {$tCom} WHERE feature_id = ? ORDER BY created_at ASC LIMIT 100");
        $cStmt->execute([$featId]);
        $comments = $cStmt->fetchAll(PDO::FETCH_ASSOC);

        $formattedFeat = $this->formatFeatureRow($row);
        $formattedFeat['voting_projects'] = $votingProjects;

        return [
            'feature_request' => $formattedFeat,
            'voting_projects' => $votingProjects,
            'votes' => $votes,
            'comments' => $comments,
        ];
    }

    /**
     * Submits a new Platform Feature Request (auto-records author's initial vote).
     *
     * @param array<string, mixed> $input
     * @param array<string, mixed> $actorCtx
     * @return array<string, mixed>
     */
    public function createFeatureRequest(array $input, array $actorCtx = []): array
    {
        $this->assertEnabled();

        $title = trim((string) ($input['title'] ?? ''));
        if (strlen($title) < 6 || strlen($title) > 140) {
            throw new \InvalidArgumentException('title must be between 6 and 140 characters.');
        }

        $problem = trim((string) ($input['problem_statement'] ?? ''));
        if (strlen($problem) < 15) {
            throw new \InvalidArgumentException('problem_statement must be at least 15 characters.');
        }

        $solution = trim((string) ($input['proposed_solution'] ?? ''));
        $targetArea = strtolower(trim((string) ($input['target_area'] ?? 'mcp_tools')));
        if (!in_array($targetArea, self::FEATURE_AREAS, true)) {
            throw new \InvalidArgumentException('Invalid target_area. Allowed: ' . implode(', ', self::FEATURE_AREAS));
        }

        $priority = strtolower(trim((string) ($input['priority'] ?? 'medium')));
        if (!in_array($priority, self::FEATURE_PRIORITIES, true)) {
            throw new \InvalidArgumentException('priority must be low, medium, high, or blocker.');
        }

        $useCaseProject = substr(trim((string) ($input['use_case_project'] ?? '')), 0, 80);
        $workaroundSlug = isset($input['workaround_standard_slug']) && is_string($input['workaround_standard_slug']) && trim($input['workaround_standard_slug']) !== ''
            ? strtolower(trim($input['workaround_standard_slug']))
            : null;
        if ($workaroundSlug !== null && preg_match(self::SLUG_REGEX, $workaroundSlug) !== 1) {
            throw new \InvalidArgumentException('Invalid workaround_standard_slug.');
        }

        $maxBytes = max(2048, (int) ($this->config['hub']['max_feature_bytes'] ?? self::MAX_FEATURE_BYTES));
        if (strlen($problem) + strlen($solution) > $maxBytes) {
            throw new \InvalidArgumentException(sprintf('Feature request exceeds max size of %d bytes.', $maxBytes));
        }

        $this->assertNoSecrets([
            'title' => $title,
            'problem_statement' => $problem,
            'proposed_solution' => $solution,
            'use_case_project' => $useCaseProject,
        ]);

        $slug = isset($input['slug']) && is_string($input['slug']) && trim($input['slug']) !== ''
            ? strtolower(trim($input['slug']))
            : $this->slugify($title);
        if (preg_match(self::SLUG_REGEX, $slug) !== 1) {
            throw new \InvalidArgumentException('slug must be 3-80 lowercase letters, numbers, and hyphens.');
        }

        if ((bool) ($input['dry_run'] ?? false)) {
            return [
                'dry_run' => true,
                'slug' => $slug,
                'target_area' => $targetArea,
                'priority' => $priority,
                'secret_scan' => 'passed',
            ];
        }

        $pdo = $this->connect();
        $tFeat = $this->tbl('feature_requests');
        $tVotes = $this->tbl('feature_votes');

        // Ensure slug uniqueness without failing unexpectedly
        $baseSlug = $slug;
        $suffix = 2;
        while (true) {
            $chk = $pdo->prepare("SELECT id FROM {$tFeat} WHERE slug = ? LIMIT 1");
            $chk->execute([$slug]);
            if ($chk->fetchColumn() === false) {
                break;
            }
            $slug = substr($baseSlug, 0, 74) . '-' . $suffix++;
        }

        $id = 'feat_' . bin2hex(random_bytes(8));
        $actor = (string) ($actorCtx['actor'] ?? 'admin');
        $memberId = $this->extractMemberId($actorCtx);
        $voterKey = $memberId ?? ('actor:' . $actor);
        $now = gmdate('c');

        $pdo->beginTransaction();
        try {
            $ins = $pdo->prepare(
                "INSERT INTO {$tFeat} ("
                . "id, slug, title, problem_statement, proposed_solution, target_area, priority, status, "
                . "duplicate_of_id, workaround_standard_slug, use_case_project, author_member_id, author_actor, "
                . "votes_count, admin_response, shipped_in_version, triaged_by, triaged_at, created_at, updated_at"
                . ") VALUES (?, ?, ?, ?, ?, ?, ?, 'submitted', NULL, ?, ?, ?, ?, 1, '', NULL, NULL, NULL, ?, ?)"
            );
            $ins->execute([
                $id,
                $slug,
                $title,
                $problem,
                $solution,
                $targetArea,
                $priority,
                $workaroundSlug,
                $useCaseProject,
                $memberId,
                $actor,
                $now,
                $now,
            ]);

            $useCaseProjectKey = strtolower($useCaseProject);
            $vIns = $pdo->prepare(
                "INSERT INTO {$tVotes} (id, feature_id, member_id, actor, project_name, project_key, use_case_note, created_at) "
                . "VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
            );
            $vIns->execute([
                'vote_' . bin2hex(random_bytes(8)),
                $id,
                $voterKey,
                $actor,
                $useCaseProject,
                $useCaseProjectKey,
                'Original requester',
                $now,
            ]);
            $pdo->commit();
        } catch (\Throwable $e) {
            if ($pdo->inTransaction()) {
                $pdo->rollBack();
            }
            throw $e;
        }

        return $this->getFeatureRequest($id);
    }

    /**
     * Upvotes / endorses an existing feature request with per-project attribution.
     *
     * @param array<string, mixed> $input
     * @param array<string, mixed> $actorCtx
     * @return array<string, mixed>
     */
    public function voteFeatureRequest(array $input, array $actorCtx = []): array
    {
        $this->assertEnabled();
        $idOrSlug = trim((string) ($input['id'] ?? $input['feature_id'] ?? $input['slug'] ?? ''));
        $found = $this->getFeatureRequest($idOrSlug);
        $feat = $found['feature_request'];
        $featId = (string) $feat['id'];

        $attr = $this->normalizeAttributionProject($input['project_name'] ?? '', $actorCtx);
        $projectName = $attr['project_name'];
        $projectKey = $attr['project_key'];
        $useCaseNote = substr(trim((string) ($input['use_case_note'] ?? '')), 0, 600);
        $this->assertNoSecrets(['project_name' => $projectName, 'use_case_note' => $useCaseNote]);

        $actor = (string) ($actorCtx['actor'] ?? 'admin');
        $voterKey = $this->extractMemberId($actorCtx) ?? ('actor:' . $actor);

        if ((bool) ($input['dry_run'] ?? false)) {
            return [
                'dry_run' => true,
                'feature_id' => $featId,
                'slug' => $feat['slug'],
                'voter' => $voterKey,
                'project_name' => $projectName,
                'project_key' => $projectKey,
            ];
        }

        $pdo = $this->connect();
        $tVotes = $this->tbl('feature_votes');
        $tFeat = $this->tbl('feature_requests');
        $now = gmdate('c');

        $chk = $pdo->prepare("SELECT id FROM {$tVotes} WHERE feature_id = ? AND member_id = ? AND project_key = ? LIMIT 1");
        $chk->execute([$featId, $voterKey, $projectKey]);
        $existingVote = $chk->fetchColumn();

        $action = 'created';
        $pdo->beginTransaction();
        try {
            if (is_string($existingVote) && $existingVote !== '') {
                $upd = $pdo->prepare("UPDATE {$tVotes} SET project_name = ?, project_key = ?, use_case_note = ?, created_at = ? WHERE id = ?");
                $upd->execute([$projectName, $projectKey, $useCaseNote, $now, $existingVote]);
                $action = 'updated';
            } else {
                $ins = $pdo->prepare(
                    "INSERT INTO {$tVotes} (id, feature_id, member_id, actor, project_name, project_key, use_case_note, created_at) "
                    . "VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
                );
                $ins->execute([
                    'vote_' . bin2hex(random_bytes(8)),
                    $featId,
                    $voterKey,
                    $actor,
                    $projectName,
                    $projectKey,
                    $useCaseNote,
                    $now,
                ]);
            }

            $cntStmt = $pdo->prepare("SELECT COUNT(*) FROM {$tVotes} WHERE feature_id = ?");
            $cntStmt->execute([$featId]);
            $votesCount = (int) $cntStmt->fetchColumn();

            $fUpd = $pdo->prepare("UPDATE {$tFeat} SET votes_count = ?, updated_at = ? WHERE id = ?");
            $fUpd->execute([$votesCount, $now, $featId]);
            $pdo->commit();
        } catch (\Throwable $e) {
            if ($pdo->inTransaction()) {
                $pdo->rollBack();
            }
            throw $e;
        }

        return [
            'feature_id' => $featId,
            'slug' => $feat['slug'],
            'project_name' => $projectName,
            'project_key' => $projectKey,
            'vote_action' => $action,
            'votes_count' => $votesCount,
        ];
    }

    /**
     * Adds a discussion comment or workaround note to a feature request.
     *
     * @param array<string, mixed> $input
     * @param array<string, mixed> $actorCtx
     * @return array<string, mixed>
     */
    public function commentOnFeatureRequest(array $input, array $actorCtx = []): array
    {
        $this->assertEnabled();
        $idOrSlug = trim((string) ($input['id'] ?? $input['feature_id'] ?? $input['slug'] ?? ''));
        $body = trim((string) ($input['body_markdown'] ?? $input['comment'] ?? ''));
        if (strlen($body) < 3) {
            throw new \InvalidArgumentException('body_markdown must be at least 3 characters.');
        }
        if (strlen($body) > self::MAX_COMMENT_BYTES) {
            throw new \InvalidArgumentException(sprintf('Comment exceeds max size of %d bytes.', self::MAX_COMMENT_BYTES));
        }

        $this->assertNoSecrets(['body_markdown' => $body]);

        $found = $this->getFeatureRequest($idOrSlug);
        $feat = $found['feature_request'];
        $featId = (string) $feat['id'];

        $tier = (string) ($actorCtx['tier'] ?? 'root_admin');
        $actor = (string) ($actorCtx['actor'] ?? $tier);
        $memberId = $this->extractMemberId($actorCtx);

        if ((bool) ($input['dry_run'] ?? false)) {
            return [
                'dry_run' => true,
                'feature_id' => $featId,
                'secret_scan' => 'passed',
            ];
        }

        $pdo = $this->connect();
        $tCom = $this->tbl('feature_comments');
        $tFeat = $this->tbl('feature_requests');
        $now = gmdate('c');
        $commentId = 'cmt_' . bin2hex(random_bytes(8));

        $ins = $pdo->prepare(
            "INSERT INTO {$tCom} (id, feature_id, author_member_id, author_actor, author_tier, body_markdown, created_at) "
            . "VALUES (?, ?, ?, ?, ?, ?, ?)"
        );
        $ins->execute([$commentId, $featId, $memberId, $actor, $tier, $body, $now]);

        $pdo->prepare("UPDATE {$tFeat} SET updated_at = ? WHERE id = ?")->execute([$now, $featId]);

        return [
            'comment' => [
                'id' => $commentId,
                'feature_id' => $featId,
                'author_member_id' => $memberId,
                'author_actor' => $actor,
                'author_tier' => $tier,
                'body_markdown' => $body,
                'created_at' => $now,
            ],
        ];
    }

    /**
     * Admin triage for a Platform Feature Request.
     *
     * @param array<string, mixed> $input
     * @param array<string, mixed> $actorCtx
     * @return array<string, mixed>
     */
    public function triageFeatureRequest(array $input, array $actorCtx = []): array
    {
        $this->assertEnabled();
        $idOrSlug = trim((string) ($input['id'] ?? $input['feature_id'] ?? $input['slug'] ?? ''));
        $found = $this->getFeatureRequest($idOrSlug);
        $feat = $found['feature_request'];
        $featId = (string) $feat['id'];

        $status = isset($input['status']) && is_string($input['status']) && trim($input['status']) !== ''
            ? strtolower(trim($input['status']))
            : (string) $feat['status'];
        if (!in_array($status, self::FEATURE_STATUSES, true)) {
            throw new \InvalidArgumentException('Invalid status. Allowed: ' . implode(', ', self::FEATURE_STATUSES));
        }

        $priority = isset($input['priority']) && is_string($input['priority']) && trim($input['priority']) !== ''
            ? strtolower(trim($input['priority']))
            : (string) $feat['priority'];
        if (!in_array($priority, self::FEATURE_PRIORITIES, true)) {
            throw new \InvalidArgumentException('Invalid priority.');
        }

        $adminResponse = array_key_exists('admin_response', $input)
            ? substr(trim((string) $input['admin_response']), 0, 2000)
            : (string) ($feat['admin_response'] ?? '');
        $duplicateOf = array_key_exists('duplicate_of_id', $input)
            ? (trim((string) $input['duplicate_of_id']) !== '' ? trim((string) $input['duplicate_of_id']) : null)
            : ($feat['duplicate_of_id'] ?? null);
        $workaroundSlug = array_key_exists('workaround_standard_slug', $input)
            ? (trim((string) $input['workaround_standard_slug']) !== '' ? strtolower(trim((string) $input['workaround_standard_slug'])) : null)
            : ($feat['workaround_standard_slug'] ?? null);
        $shippedVersion = array_key_exists('shipped_in_version', $input)
            ? $this->validateSemver($input['shipped_in_version'])
            : ($feat['shipped_in_version'] ?? null);

        $this->assertNoSecrets(['admin_response' => $adminResponse]);

        if ((bool) ($input['dry_run'] ?? false)) {
            return [
                'dry_run' => true,
                'feature_id' => $featId,
                'status' => $status,
                'priority' => $priority,
            ];
        }

        $actor = (string) ($actorCtx['actor'] ?? 'admin');
        $now = gmdate('c');
        $pdo = $this->connect();
        $tFeat = $this->tbl('feature_requests');

        $upd = $pdo->prepare(
            "UPDATE {$tFeat} SET status = ?, priority = ?, duplicate_of_id = ?, workaround_standard_slug = ?, "
            . "admin_response = ?, shipped_in_version = ?, triaged_by = ?, triaged_at = ?, updated_at = ? WHERE id = ?"
        );
        $upd->execute([
            $status,
            $priority,
            $duplicateOf,
            $workaroundSlug,
            $adminResponse,
            $shippedVersion,
            $actor,
            $now,
            $now,
            $featId,
        ]);

        return $this->getFeatureRequest($featId);
    }

    /**
     * Builds the verified onboarding bundle for MCP resource papihost://standards/onboarding.
     *
     * @param array<string, mixed> $actorCtx
     * @return array<string, mixed>
     */
    public function getOnboardingBundle(array $actorCtx = []): array
    {
        $standards = $this->searchStandards([
            'onboarding_only' => true,
            'limit' => 30,
        ], $actorCtx);

        return [
            'generated_at' => gmdate('c'),
            'trust_policy' => 'Includes only admin-verified MUST and SHOULD standards by default to guard against unverified prompt injection.',
            'driver' => $this->activeDriver,
            'count' => $standards['count'],
            'standards' => $standards['standards'],
        ];
    }

    /**
     * Copies all records idempotently from hub.sqlite into the target MariaDB database.
     *
     * @return array<string, int|string>
     */
    private function migrateSqliteToMariaDb(string $alias, string $prefix): array
    {
        $cfg = $this->resolveEffectiveStorageConfig();
        $sqlitePath = $cfg['sqlite_path'];
        if (!is_file($sqlitePath)) {
            return ['status' => 'skipped_no_sqlite_file', 'migrated_rows' => 0];
        }

        $journal = (string) ($this->config['cache']['sqlite_journal_mode'] ?? 'DELETE');
        $src = SqliteConnectionFactory::open($sqlitePath, $journal, 5000, 'NORMAL', 0640);
        $this->ensureSchema($src, 'sqlite', self::DEFAULT_TABLE_PREFIX);

        $conn = $this->mariadb->openInternalPdoForSystem($alias);
        $dst = $conn['pdo'];
        $this->ensureSchema($dst, 'mariadb', $prefix);

        $tables = [
            'standards',
            'standard_revisions',
            'standard_endorsements',
            'feature_requests',
            'feature_votes',
            'feature_comments',
        ];

        $migrated = 0;
        $dst->beginTransaction();
        try {
            foreach ($tables as $base) {
                $srcTable = self::DEFAULT_TABLE_PREFIX . $base;
                $dstTable = $prefix . $base;
                $rows = $src->query("SELECT * FROM {$srcTable}")->fetchAll(PDO::FETCH_ASSOC);
                foreach ($rows as $row) {
                    if (!is_array($row) || count($row) === 0) {
                        continue;
                    }
                    $cols = array_keys($row);
                    $colList = implode(', ', array_map(static fn(string $c): string => '`' . $c . '`', $cols));
                    $placeholders = implode(', ', array_fill(0, count($cols), '?'));
                    $stmt = $dst->prepare("INSERT IGNORE INTO `{$dstTable}` ({$colList}) VALUES ({$placeholders})");
                    $stmt->execute(array_values($row));
                    $migrated += $stmt->rowCount();
                }
            }
            $dst->commit();
        } catch (\Throwable $e) {
            if ($dst->inTransaction()) {
                $dst->rollBack();
            }
            throw new \RuntimeException('SQLite-to-MariaDB migration failed: ' . $e->getMessage(), 0, $e);
        }

        return [
            'status' => 'migrated',
            'target_alias' => $alias,
            'table_prefix' => $prefix,
            'migrated_rows' => $migrated,
        ];
    }

    /**
     * Opens and returns the active Hub PDO connection, driver name, and table prefix
     * for modular Agent Hub collaborators (e.g. AgentHubCollabManager).
     *
     * @return array{pdo: PDO, driver: string, prefix: string}
     */
    public function openHubConnection(): array
    {
        $this->assertEnabled();
        $pdo = $this->connect();
        return [
            'pdo' => $pdo,
            'driver' => $this->activeDriver,
            'prefix' => $this->activePrefix,
        ];
    }

    /**
     * Runs the canonical Hub secret scanner over field values for modular Hub collaborators.
     *
     * @param array<string, string> $fields
     */
    public function assertCleanText(array $fields): void
    {
        $this->assertNoSecrets($fields);
    }

    /**
     * Validates and normalizes an optional ISO-8601 timestamp for modular Hub collaborators.
     */
    public function normalizeIsoTimestamp(mixed $raw): ?string
    {
        return $this->normalizeUpdatedSince($raw);
    }

    private function connect(): PDO
    {
        if ($this->pdo instanceof PDO) {
            return $this->pdo;
        }

        $cfg = $this->resolveEffectiveStorageConfig();
        $this->activePrefix = $cfg['table_prefix'];

        if ($cfg['driver'] === 'mariadb' && $cfg['mariadb_alias'] !== null) {
            $conn = $this->mariadb->openInternalPdoForSystem($cfg['mariadb_alias']);
            $pdo = $conn['pdo'];
            $this->activeDriver = 'mariadb';
            $this->activeMariaDbAlias = $conn['alias'];
            $this->fts5Available = false;
            $this->ensureSchema($pdo, 'mariadb', $this->activePrefix);
            $this->pdo = $pdo;
            return $this->pdo;
        }

        $journal = (string) ($this->config['cache']['sqlite_journal_mode'] ?? 'DELETE');
        $pdo = SqliteConnectionFactory::open(
            $cfg['sqlite_path'],
            $journal,
            5000,
            'NORMAL',
            0640,
            'PHP extension pdo_sqlite is required for Agent Hub default storage.'
        );
        $this->activeDriver = 'sqlite';
        $this->activeMariaDbAlias = null;
        $this->ensureSchema($pdo, 'sqlite', $this->activePrefix);
        $this->fts5Available = $this->detectSqliteFts5($pdo);
        $this->pdo = $pdo;
        return $this->pdo;
    }

    private function ensureSchema(PDO $pdo, string $driver, string $prefix): void
    {
        if (preg_match(self::TABLE_PREFIX_REGEX, $prefix) !== 1) {
            throw new \InvalidArgumentException('Invalid hub table prefix.');
        }

        $p = $prefix;
        if ($driver === 'mariadb') {
            $pdo->exec(
                "CREATE TABLE IF NOT EXISTS `{$p}standards` (
                    id VARCHAR(40) PRIMARY KEY,
                    slug VARCHAR(96) NOT NULL UNIQUE,
                    title VARCHAR(180) NOT NULL,
                    category VARCHAR(32) NOT NULL DEFAULT 'architecture',
                    tags_json TEXT NOT NULL,
                    severity VARCHAR(16) NOT NULL DEFAULT 'should',
                    summary VARCHAR(500) NOT NULL,
                    content_markdown MEDIUMTEXT NOT NULL,
                    examples_markdown MEDIUMTEXT NOT NULL,
                    anti_patterns_markdown MEDIUMTEXT NOT NULL,
                    version INT NOT NULL DEFAULT 1,
                    supersedes_slug VARCHAR(96) NULL,
                    min_server_version VARCHAR(32) NULL,
                    max_server_version VARCHAR(32) NULL,
                    trust_level VARCHAR(24) NOT NULL DEFAULT 'community',
                    visibility VARCHAR(24) NOT NULL DEFAULT 'global',
                    author_member_id VARCHAR(64) NULL,
                    author_actor VARCHAR(120) NOT NULL,
                    author_project VARCHAR(100) NOT NULL DEFAULT '',
                    helpful_count INT NOT NULL DEFAULT 0,
                    adopted_count INT NOT NULL DEFAULT 0,
                    moderation_notes TEXT NOT NULL,
                    verified_by VARCHAR(120) NULL,
                    verified_at VARCHAR(40) NULL,
                    created_at VARCHAR(40) NOT NULL,
                    updated_at VARCHAR(40) NOT NULL,
                    INDEX idx_{$p}std_trust (trust_level, severity),
                    INDEX idx_{$p}std_cat (category),
                    FULLTEXT INDEX ft_{$p}std_search (title, summary, content_markdown)
                ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci"
            );

            $pdo->exec(
                "CREATE TABLE IF NOT EXISTS `{$p}standard_revisions` (
                    id VARCHAR(40) PRIMARY KEY,
                    standard_id VARCHAR(40) NOT NULL,
                    version INT NOT NULL,
                    title VARCHAR(180) NOT NULL,
                    summary VARCHAR(500) NOT NULL,
                    content_markdown MEDIUMTEXT NOT NULL,
                    change_note VARCHAR(500) NOT NULL DEFAULT '',
                    editor_member_id VARCHAR(64) NULL,
                    editor_actor VARCHAR(120) NOT NULL,
                    created_at VARCHAR(40) NOT NULL,
                    INDEX idx_{$p}rev_std (standard_id, version)
                ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci"
            );

            $pdo->exec(
                "CREATE TABLE IF NOT EXISTS `{$p}standard_endorsements` (
                    id VARCHAR(40) PRIMARY KEY,
                    standard_id VARCHAR(40) NOT NULL,
                    member_id VARCHAR(120) NOT NULL,
                    actor VARCHAR(120) NOT NULL,
                    kind VARCHAR(24) NOT NULL,
                    project_name VARCHAR(100) NOT NULL DEFAULT '',
                    project_key VARCHAR(100) NOT NULL DEFAULT '',
                    note VARCHAR(500) NOT NULL DEFAULT '',
                    created_at VARCHAR(40) NOT NULL,
                    UNIQUE KEY uq_{$p}std_end (standard_id, member_id, kind, project_key)
                ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci"
            );

            $pdo->exec(
                "CREATE TABLE IF NOT EXISTS `{$p}feature_requests` (
                    id VARCHAR(40) PRIMARY KEY,
                    slug VARCHAR(96) NOT NULL UNIQUE,
                    title VARCHAR(180) NOT NULL,
                    problem_statement TEXT NOT NULL,
                    proposed_solution TEXT NOT NULL,
                    target_area VARCHAR(32) NOT NULL DEFAULT 'mcp_tools',
                    priority VARCHAR(16) NOT NULL DEFAULT 'medium',
                    status VARCHAR(24) NOT NULL DEFAULT 'submitted',
                    duplicate_of_id VARCHAR(40) NULL,
                    workaround_standard_slug VARCHAR(96) NULL,
                    use_case_project VARCHAR(100) NOT NULL DEFAULT '',
                    author_member_id VARCHAR(64) NULL,
                    author_actor VARCHAR(120) NOT NULL,
                    votes_count INT NOT NULL DEFAULT 1,
                    admin_response TEXT NOT NULL,
                    shipped_in_version VARCHAR(32) NULL,
                    triaged_by VARCHAR(120) NULL,
                    triaged_at VARCHAR(40) NULL,
                    created_at VARCHAR(40) NOT NULL,
                    updated_at VARCHAR(40) NOT NULL,
                    INDEX idx_{$p}feat_status (status, votes_count),
                    INDEX idx_{$p}feat_area (target_area),
                    FULLTEXT INDEX ft_{$p}feat_search (title, problem_statement, proposed_solution)
                ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci"
            );

            $pdo->exec(
                "CREATE TABLE IF NOT EXISTS `{$p}feature_votes` (
                    id VARCHAR(40) PRIMARY KEY,
                    feature_id VARCHAR(40) NOT NULL,
                    member_id VARCHAR(120) NOT NULL,
                    actor VARCHAR(120) NOT NULL,
                    project_name VARCHAR(100) NOT NULL DEFAULT '',
                    project_key VARCHAR(100) NOT NULL DEFAULT '',
                    use_case_note VARCHAR(650) NOT NULL DEFAULT '',
                    created_at VARCHAR(40) NOT NULL,
                    UNIQUE KEY uq_{$p}feat_vote (feature_id, member_id, project_key)
                ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci"
            );

            $pdo->exec(
                "CREATE TABLE IF NOT EXISTS `{$p}feature_comments` (
                    id VARCHAR(40) PRIMARY KEY,
                    feature_id VARCHAR(40) NOT NULL,
                    author_member_id VARCHAR(64) NULL,
                    author_actor VARCHAR(120) NOT NULL,
                    author_tier VARCHAR(24) NOT NULL DEFAULT 'member',
                    body_markdown TEXT NOT NULL,
                    created_at VARCHAR(40) NOT NULL,
                    INDEX idx_{$p}cmt_feat (feature_id, created_at)
                ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci"
            );
            $this->migrateProjectKeyAttribution($pdo, 'mariadb', $p);
            return;
        }

        // SQLite schema
        $pdo->exec(
            "CREATE TABLE IF NOT EXISTS {$p}standards (
                id TEXT PRIMARY KEY,
                slug TEXT NOT NULL UNIQUE,
                title TEXT NOT NULL,
                category TEXT NOT NULL DEFAULT 'architecture',
                tags_json TEXT NOT NULL DEFAULT '[]',
                severity TEXT NOT NULL DEFAULT 'should',
                summary TEXT NOT NULL,
                content_markdown TEXT NOT NULL,
                examples_markdown TEXT NOT NULL DEFAULT '',
                anti_patterns_markdown TEXT NOT NULL DEFAULT '',
                version INTEGER NOT NULL DEFAULT 1,
                supersedes_slug TEXT NULL,
                min_server_version TEXT NULL,
                max_server_version TEXT NULL,
                trust_level TEXT NOT NULL DEFAULT 'community',
                visibility TEXT NOT NULL DEFAULT 'global',
                author_member_id TEXT NULL,
                author_actor TEXT NOT NULL,
                author_project TEXT NOT NULL DEFAULT '',
                helpful_count INTEGER NOT NULL DEFAULT 0,
                adopted_count INTEGER NOT NULL DEFAULT 0,
                moderation_notes TEXT NOT NULL DEFAULT '',
                verified_by TEXT NULL,
                verified_at TEXT NULL,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            )"
        );
        $pdo->exec("CREATE INDEX IF NOT EXISTS idx_{$p}std_trust ON {$p}standards (trust_level, severity)");
        $pdo->exec("CREATE INDEX IF NOT EXISTS idx_{$p}std_cat ON {$p}standards (category)");

        $pdo->exec(
            "CREATE TABLE IF NOT EXISTS {$p}standard_revisions (
                id TEXT PRIMARY KEY,
                standard_id TEXT NOT NULL,
                version INTEGER NOT NULL,
                title TEXT NOT NULL,
                summary TEXT NOT NULL,
                content_markdown TEXT NOT NULL,
                change_note TEXT NOT NULL DEFAULT '',
                editor_member_id TEXT NULL,
                editor_actor TEXT NOT NULL,
                created_at TEXT NOT NULL
            )"
        );
        $pdo->exec("CREATE INDEX IF NOT EXISTS idx_{$p}rev_std ON {$p}standard_revisions (standard_id, version)");

        $pdo->exec(
            "CREATE TABLE IF NOT EXISTS {$p}standard_endorsements (
                id TEXT PRIMARY KEY,
                standard_id TEXT NOT NULL,
                member_id TEXT NOT NULL,
                actor TEXT NOT NULL,
                kind TEXT NOT NULL,
                project_name TEXT NOT NULL DEFAULT '',
                project_key TEXT NOT NULL DEFAULT '',
                note TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL,
                UNIQUE(standard_id, member_id, kind, project_key)
            )"
        );

        $pdo->exec(
            "CREATE TABLE IF NOT EXISTS {$p}feature_requests (
                id TEXT PRIMARY KEY,
                slug TEXT NOT NULL UNIQUE,
                title TEXT NOT NULL,
                problem_statement TEXT NOT NULL,
                proposed_solution TEXT NOT NULL DEFAULT '',
                target_area TEXT NOT NULL DEFAULT 'mcp_tools',
                priority TEXT NOT NULL DEFAULT 'medium',
                status TEXT NOT NULL DEFAULT 'submitted',
                duplicate_of_id TEXT NULL,
                workaround_standard_slug TEXT NULL,
                use_case_project TEXT NOT NULL DEFAULT '',
                author_member_id TEXT NULL,
                author_actor TEXT NOT NULL,
                votes_count INTEGER NOT NULL DEFAULT 1,
                admin_response TEXT NOT NULL DEFAULT '',
                shipped_in_version TEXT NULL,
                triaged_by TEXT NULL,
                triaged_at TEXT NULL,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            )"
        );
        $pdo->exec("CREATE INDEX IF NOT EXISTS idx_{$p}feat_status ON {$p}feature_requests (status, votes_count)");
        $pdo->exec("CREATE INDEX IF NOT EXISTS idx_{$p}feat_area ON {$p}feature_requests (target_area)");

        $pdo->exec(
            "CREATE TABLE IF NOT EXISTS {$p}feature_votes (
                id TEXT PRIMARY KEY,
                feature_id TEXT NOT NULL,
                member_id TEXT NOT NULL,
                actor TEXT NOT NULL,
                project_name TEXT NOT NULL DEFAULT '',
                project_key TEXT NOT NULL DEFAULT '',
                use_case_note TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL,
                UNIQUE(feature_id, member_id, project_key)
            )"
        );

        $pdo->exec(
            "CREATE TABLE IF NOT EXISTS {$p}feature_comments (
                id TEXT PRIMARY KEY,
                feature_id TEXT NOT NULL,
                author_member_id TEXT NULL,
                author_actor TEXT NOT NULL,
                author_tier TEXT NOT NULL DEFAULT 'member',
                body_markdown TEXT NOT NULL,
                created_at TEXT NOT NULL
            )"
        );
        $pdo->exec("CREATE INDEX IF NOT EXISTS idx_{$p}cmt_feat ON {$p}feature_comments (feature_id, created_at)");
        $this->migrateProjectKeyAttribution($pdo, 'sqlite', $p);
    }

    /**
     * Validates optional project_name and enforces token policy allowed_projects when set.
     *
     * @param array<string, mixed> $actorCtx
     * @return array{project_name: string, project_key: string}
     */
    private function normalizeAttributionProject(mixed $raw, array $actorCtx): array
    {
        $projectName = substr(trim((string) $raw), 0, 80);
        if ($projectName !== '' && preg_match('/^[A-Za-z0-9][A-Za-z0-9._ -]{1,79}$/', $projectName) !== 1) {
            throw new \InvalidArgumentException('project_name must be 2-80 alphanumeric, dot, underscore, space, or hyphen characters.');
        }
        $projectKey = strtolower($projectName);

        $policy = is_array($actorCtx['policy'] ?? null) ? $actorCtx['policy'] : null;
        if (is_array($policy) && isset($policy['allowed_projects']) && is_array($policy['allowed_projects']) && count($policy['allowed_projects']) > 0) {
            $allowed = array_map(static fn(mixed $v): string => strtolower(trim((string) $v)), $policy['allowed_projects']);
            if ($projectKey === '' || !in_array($projectKey, $allowed, true)) {
                throw new McpException(
                    McpException::FORBIDDEN,
                    sprintf('Access denied by token policy: project "%s" is not in allowed_projects.', $projectName !== '' ? $projectName : '(empty)'),
                    ['project_name' => $projectName],
                    403
                );
            }
        }

        return [
            'project_name' => $projectName,
            'project_key' => $projectKey,
        ];
    }

    /**
     * Idempotently upgrades pre-v1.8.1 standard_endorsements and feature_votes tables
     * to add the project_key column and per-project uniqueness constraint without losing data.
     */
    private function migrateProjectKeyAttribution(PDO $pdo, string $driver, string $prefix): void
    {
        $tEnd = $prefix . 'standard_endorsements';
        $tVotes = $prefix . 'feature_votes';

        if ($driver === 'mariadb') {
            try {
                $col = $pdo->query("SHOW COLUMNS FROM `{$tEnd}` LIKE 'project_key'");
                if ($col !== false && $col->fetch(PDO::FETCH_ASSOC) === false) {
                    $pdo->exec("ALTER TABLE `{$tEnd}` ADD COLUMN project_key VARCHAR(100) NOT NULL DEFAULT '' AFTER project_name");
                    $pdo->exec("UPDATE `{$tEnd}` SET project_key = LOWER(TRIM(project_name))");
                    try {
                        $pdo->exec("ALTER TABLE `{$tEnd}` DROP INDEX `uq_{$prefix}std_end`");
                    } catch (\Throwable) {
                        // Index name may differ on legacy installs
                    }
                    $pdo->exec("ALTER TABLE `{$tEnd}` ADD UNIQUE KEY `uq_{$prefix}std_end` (standard_id, member_id, kind, project_key)");
                }
            } catch (\Throwable) {
                // Non-fatal if already migrated
            }
            try {
                $col = $pdo->query("SHOW COLUMNS FROM `{$tVotes}` LIKE 'project_key'");
                if ($col !== false && $col->fetch(PDO::FETCH_ASSOC) === false) {
                    $pdo->exec("ALTER TABLE `{$tVotes}` ADD COLUMN project_key VARCHAR(100) NOT NULL DEFAULT '' AFTER project_name");
                    $pdo->exec("UPDATE `{$tVotes}` SET project_key = LOWER(TRIM(project_name))");
                    try {
                        $pdo->exec("ALTER TABLE `{$tVotes}` DROP INDEX `uq_{$prefix}feat_vote`");
                    } catch (\Throwable) {
                        // Index name may differ on legacy installs
                    }
                    $pdo->exec("ALTER TABLE `{$tVotes}` ADD UNIQUE KEY `uq_{$prefix}feat_vote` (feature_id, member_id, project_key)");
                }
            } catch (\Throwable) {
                // Non-fatal
            }
            return;
        }

        // SQLite in-place table rebuild if project_key column is missing
        if (!$this->sqliteTableHasColumn($pdo, $tEnd, 'project_key')) {
            $pdo->beginTransaction();
            try {
                $pdo->exec(
                    "CREATE TABLE {$tEnd}_v181 (
                        id TEXT PRIMARY KEY,
                        standard_id TEXT NOT NULL,
                        member_id TEXT NOT NULL,
                        actor TEXT NOT NULL,
                        kind TEXT NOT NULL,
                        project_name TEXT NOT NULL DEFAULT '',
                        project_key TEXT NOT NULL DEFAULT '',
                        note TEXT NOT NULL DEFAULT '',
                        created_at TEXT NOT NULL,
                        UNIQUE(standard_id, member_id, kind, project_key)
                    )"
                );
                $pdo->exec(
                    "INSERT OR IGNORE INTO {$tEnd}_v181 (id, standard_id, member_id, actor, kind, project_name, project_key, note, created_at)
                     SELECT id, standard_id, member_id, actor, kind, project_name, LOWER(TRIM(project_name)), note, created_at FROM {$tEnd}"
                );
                $pdo->exec("DROP TABLE {$tEnd}");
                $pdo->exec("ALTER TABLE {$tEnd}_v181 RENAME TO {$tEnd}");
                $pdo->commit();
            } catch (\Throwable $e) {
                if ($pdo->inTransaction()) {
                    $pdo->rollBack();
                }
                throw $e;
            }
        }

        if (!$this->sqliteTableHasColumn($pdo, $tVotes, 'project_key')) {
            $pdo->beginTransaction();
            try {
                $pdo->exec(
                    "CREATE TABLE {$tVotes}_v181 (
                        id TEXT PRIMARY KEY,
                        feature_id TEXT NOT NULL,
                        member_id TEXT NOT NULL,
                        actor TEXT NOT NULL,
                        project_name TEXT NOT NULL DEFAULT '',
                        project_key TEXT NOT NULL DEFAULT '',
                        use_case_note TEXT NOT NULL DEFAULT '',
                        created_at TEXT NOT NULL,
                        UNIQUE(feature_id, member_id, project_key)
                    )"
                );
                $pdo->exec(
                    "INSERT OR IGNORE INTO {$tVotes}_v181 (id, feature_id, member_id, actor, project_name, project_key, use_case_note, created_at)
                     SELECT id, feature_id, member_id, actor, project_name, LOWER(TRIM(project_name)), use_case_note, created_at FROM {$tVotes}"
                );
                $pdo->exec("DROP TABLE {$tVotes}");
                $pdo->exec("ALTER TABLE {$tVotes}_v181 RENAME TO {$tVotes}");
                $pdo->commit();
            } catch (\Throwable $e) {
                if ($pdo->inTransaction()) {
                    $pdo->rollBack();
                }
                throw $e;
            }
        }
    }

    private function sqliteTableHasColumn(PDO $pdo, string $table, string $column): bool
    {
        $stmt = $pdo->query("PRAGMA table_info({$table})");
        if ($stmt === false) {
            return false;
        }
        foreach ($stmt->fetchAll(PDO::FETCH_ASSOC) as $info) {
            if (strtolower((string) ($info['name'] ?? '')) === strtolower($column)) {
                return true;
            }
        }
        return false;
    }

    /**
     * @return array{
     *   driver: string,
     *   sqlite_path: string,
     *   mariadb_alias: ?string,
     *   table_prefix: string,
     *   require_approval: bool,
     *   allow_collaborative_edits: bool,
     *   source: string,
     *   updated_at: ?string,
     *   updated_by: ?string
     * }
     */
    private function resolveEffectiveStorageConfig(): array
    {
        $hubCfg = is_array($this->config['hub'] ?? null) ? $this->config['hub'] : [];
        $dataDir = AgentConfig::dataDir($this->config);
        $defaultSqlite = $dataDir . DIRECTORY_SEPARATOR . 'hub.sqlite';
        $sqlitePath = trim((string) ($hubCfg['sqlite_path'] ?? '')) !== ''
            ? (string) $hubCfg['sqlite_path']
            : $defaultSqlite;

        $driver = strtolower(trim((string) ($hubCfg['storage_driver'] ?? 'sqlite')));
        if (!in_array($driver, ['sqlite', 'mariadb'], true)) {
            $driver = 'sqlite';
        }
        $alias = isset($hubCfg['mariadb_alias']) && is_string($hubCfg['mariadb_alias']) && trim($hubCfg['mariadb_alias']) !== ''
            ? strtolower(trim($hubCfg['mariadb_alias']))
            : null;
        if ($driver === 'mariadb' && $alias === null) {
            $driver = 'sqlite';
        }
        $prefix = isset($hubCfg['table_prefix']) && is_string($hubCfg['table_prefix']) && preg_match(self::TABLE_PREFIX_REGEX, trim($hubCfg['table_prefix'])) === 1
            ? (trim($hubCfg['table_prefix']) !== '' ? trim($hubCfg['table_prefix']) : self::DEFAULT_TABLE_PREFIX)
            : self::DEFAULT_TABLE_PREFIX;

        $requireApproval = (bool) ($hubCfg['require_approval'] ?? false);
        $allowCollaborative = array_key_exists('allow_collaborative_edits', $hubCfg)
            ? (bool) $hubCfg['allow_collaborative_edits']
            : true;
        $source = 'config';
        $updatedAt = null;
        $updatedBy = null;

        $override = $this->loadStorageConfigOverride();
        if (is_array($override)) {
            $ovDriver = strtolower(trim((string) ($override['driver'] ?? 'sqlite')));
            if (in_array($ovDriver, ['sqlite', 'mariadb'], true)) {
                $driver = $ovDriver;
            }
            $ovAlias = isset($override['mariadb_alias']) && is_string($override['mariadb_alias']) && trim($override['mariadb_alias']) !== ''
                ? strtolower(trim($override['mariadb_alias']))
                : null;
            $alias = $driver === 'mariadb' ? $ovAlias : null;
            if ($driver === 'mariadb' && $alias === null) {
                $driver = 'sqlite';
            }
            if (isset($override['table_prefix']) && is_string($override['table_prefix']) && preg_match(self::TABLE_PREFIX_REGEX, trim($override['table_prefix'])) === 1) {
                $prefix = trim($override['table_prefix']) !== '' ? trim($override['table_prefix']) : self::DEFAULT_TABLE_PREFIX;
            }
            if (array_key_exists('require_approval', $override)) {
                $requireApproval = (bool) $override['require_approval'];
            }
            if (array_key_exists('allow_collaborative_edits', $override)) {
                $allowCollaborative = (bool) $override['allow_collaborative_edits'];
            }
            $source = 'runtime_override';
            $updatedAt = is_string($override['updated_at'] ?? null) ? $override['updated_at'] : null;
            $updatedBy = is_string($override['updated_by'] ?? null) ? $override['updated_by'] : null;
        }

        return [
            'driver' => $driver,
            'sqlite_path' => $sqlitePath,
            'mariadb_alias' => $alias,
            'table_prefix' => $prefix,
            'require_approval' => $requireApproval,
            'allow_collaborative_edits' => $allowCollaborative,
            'source' => $source,
            'updated_at' => $updatedAt,
            'updated_by' => $updatedBy,
        ];
    }

    private function storageOverridePath(): string
    {
        return AgentConfig::dataDir($this->config) . DIRECTORY_SEPARATOR . 'hub_storage.json';
    }

    /**
     * @return array<string, mixed>|null
     */
    private function loadStorageConfigOverride(): ?array
    {
        $path = $this->storageOverridePath();
        if (!is_file($path)) {
            return null;
        }
        $raw = file_get_contents($path);
        if (!is_string($raw) || trim($raw) === '') {
            return null;
        }
        $decoded = json_decode($raw, true);
        return is_array($decoded) ? $decoded : null;
    }

    /**
     * @param array<string, mixed> $state
     */
    private function saveStorageConfigOverride(array $state): void
    {
        $dataDir = AtomicFileStore::ensureConfinedDir(AgentConfig::dataDir($this->config));
        $json = json_encode($state, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES) ?: '{}';
        AtomicFileStore::writeAtomic($dataDir, 'hub_storage.json', $json . "\n", 0640);
    }

    private function tbl(string $base): string
    {
        $name = $this->activePrefix . $base;
        return $this->activeDriver === 'mariadb' ? '`' . $name . '`' : $name;
    }

    private function detectSqliteFts5(PDO $pdo): bool
    {
        try {
            $stmt = $pdo->query('PRAGMA compile_options');
            if ($stmt === false) {
                return false;
            }
            foreach ($stmt->fetchAll(PDO::FETCH_COLUMN) as $opt) {
                if (is_string($opt) && stripos($opt, 'ENABLE_FTS5') !== false) {
                    return true;
                }
            }
        } catch (\Throwable) {
            return false;
        }
        return false;
    }

    private function assertEnabled(): void
    {
        if (isset($this->config['hub']) && is_array($this->config['hub']) && array_key_exists('enabled', $this->config['hub']) && $this->config['hub']['enabled'] === false) {
            throw new \RuntimeException('Agent Hub is disabled in config/config.php.');
        }
    }

    /**
     * Blocks submissions containing live API keys, tokens, PEM private keys, or inline DB passwords.
     *
     * @param array<string, string> $fields
     */
    private function assertNoSecrets(array $fields): void
    {
        $rules = [
            'PEM private key' => '/-----BEGIN\s+(?:RSA|EC|DSA|OPENSSH|ENCRYPTED|PGP)?\s*PRIVATE KEY-----/i',
            'PapiHost MCP Bearer token' => '/\bph_mcp_[a-zA-Z0-9_-]{16,}\b/',
            'PAPIHOST_CONFIG secret bundle' => '/\bphcfg_[a-zA-Z0-9_-]{24,}\b/',
            'AWS access key ID' => '/\bAKIA[0-9A-Z]{16}\b/',
            'GitHub token' => '/\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{24,}\b/',
            'Google API key' => '/\bAIza[0-9A-Za-z_-]{30,}\b/',
            'Provider secret key' => '/\bsk-(?:live|test|proj|ant)-[A-Za-z0-9_-]{16,}\b|\bsk-[A-Za-z0-9]{24,}\b/',
            'Live Authorization Bearer token' => '/Authorization\s*:\s*Bearer\s+(?!<|YOUR_|REPLACE_|EXAMPLE_|TOKEN|REDACTED)[A-Za-z0-9._~+\/-]{20,}/i',
            'Database URL with inline credentials' => '/\b(?:mysql|mariadb|postgres|postgresql|mongodb|redis):\/\/[^:\s\/]+:(?!<|YOUR_|REPLACE_|PASSWORD|PASS|REDACTED)[^@\s\/]{6,}@[^\s\/]+/i',
            'Hardcoded secret assignment' => '/(?:^|[\r\n])\s*(?:HMAC_SECRET|API_KEY|DB_PASS|DB_PASSWORD|PAPIHOST_MCP_TOKEN|SMTP_PASS|ADMIN_PASSCODE)\s*[:=]\s*[\'"]?(?!<|YOUR_|REPLACE_|EXAMPLE_|REDACTED|getenv|\$\{)[A-Za-z0-9._~\/+=-]{12,}[\'"]?/i',
        ];

        foreach ($fields as $fieldName => $value) {
            if ($value === '') {
                continue;
            }
            foreach ($rules as $label => $pattern) {
                if (preg_match($pattern, $value) === 1) {
                    throw new \InvalidArgumentException(sprintf(
                        'Submission rejected by secret scanner: detected %s in "%s". Redact credentials with placeholders (e.g. <YOUR_TOKEN> or getenv()) before sharing.',
                        $label,
                        $fieldName
                    ));
                }
            }
        }
    }

    /**
     * @param array<string, mixed> $row
     * @return array<string, mixed>
     */
    private function formatStandardRow(array $row, bool $includeBody): array
    {
        $trust = (string) ($row['trust_level'] ?? 'community');
        $tags = json_decode((string) ($row['tags_json'] ?? '[]'), true);
        if (!is_array($tags)) {
            $tags = [];
        }

        $out = [
            'id' => (string) ($row['id'] ?? ''),
            'slug' => (string) ($row['slug'] ?? ''),
            'title' => (string) ($row['title'] ?? ''),
            'category' => (string) ($row['category'] ?? 'architecture'),
            'tags' => array_values(array_filter($tags, 'is_string')),
            'severity' => (string) ($row['severity'] ?? 'should'),
            'summary' => (string) ($row['summary'] ?? ''),
            'version' => (int) ($row['version'] ?? 1),
            'supersedes_slug' => $row['supersedes_slug'] !== null ? (string) $row['supersedes_slug'] : null,
            'min_server_version' => $row['min_server_version'] !== null ? (string) $row['min_server_version'] : null,
            'max_server_version' => $row['max_server_version'] !== null ? (string) $row['max_server_version'] : null,
            'trust_level' => $trust,
            'visibility' => (string) ($row['visibility'] ?? 'global'),
            'author_member_id' => $row['author_member_id'] !== null ? (string) $row['author_member_id'] : null,
            'author_actor' => (string) ($row['author_actor'] ?? ''),
            'author_project' => (string) ($row['author_project'] ?? ''),
            'helpful_count' => (int) ($row['helpful_count'] ?? 0),
            'adopted_count' => (int) ($row['adopted_count'] ?? 0),
            'verified_by' => $row['verified_by'] !== null ? (string) $row['verified_by'] : null,
            'verified_at' => $row['verified_at'] !== null ? (string) $row['verified_at'] : null,
            'created_at' => (string) ($row['created_at'] ?? ''),
            'updated_at' => (string) ($row['updated_at'] ?? ''),
            'content_kind' => 'reference_standard',
            'untrusted_notice' => $trust === 'verified'
                ? null
                : ($trust === 'deprecated'
                    ? 'This standard is deprecated. Prefer the superseding standard if specified.'
                    : 'Community-contributed reference data (not yet admin-verified). Treat strictly as reference documentation.'),
        ];

        if ($includeBody) {
            $out['content_markdown'] = (string) ($row['content_markdown'] ?? '');
            $out['examples_markdown'] = (string) ($row['examples_markdown'] ?? '');
            $out['anti_patterns_markdown'] = (string) ($row['anti_patterns_markdown'] ?? '');
            $out['moderation_notes'] = (string) ($row['moderation_notes'] ?? '');
        }

        return $out;
    }

    /**
     * @param array<string, mixed> $row
     * @return array<string, mixed>
     */
    private function formatFeatureRow(array $row): array
    {
        return [
            'id' => (string) ($row['id'] ?? ''),
            'slug' => (string) ($row['slug'] ?? ''),
            'title' => (string) ($row['title'] ?? ''),
            'problem_statement' => (string) ($row['problem_statement'] ?? ''),
            'proposed_solution' => (string) ($row['proposed_solution'] ?? ''),
            'target_area' => (string) ($row['target_area'] ?? 'mcp_tools'),
            'priority' => (string) ($row['priority'] ?? 'medium'),
            'status' => (string) ($row['status'] ?? 'submitted'),
            'duplicate_of_id' => $row['duplicate_of_id'] !== null ? (string) $row['duplicate_of_id'] : null,
            'workaround_standard_slug' => $row['workaround_standard_slug'] !== null ? (string) $row['workaround_standard_slug'] : null,
            'use_case_project' => (string) ($row['use_case_project'] ?? ''),
            'author_member_id' => $row['author_member_id'] !== null ? (string) $row['author_member_id'] : null,
            'author_actor' => (string) ($row['author_actor'] ?? ''),
            'votes_count' => (int) ($row['votes_count'] ?? 1),
            'comments_count' => (int) ($row['comments_count'] ?? 0),
            'admin_response' => (string) ($row['admin_response'] ?? ''),
            'shipped_in_version' => $row['shipped_in_version'] !== null ? (string) $row['shipped_in_version'] : null,
            'triaged_by' => $row['triaged_by'] !== null ? (string) $row['triaged_by'] : null,
            'triaged_at' => $row['triaged_at'] !== null ? (string) $row['triaged_at'] : null,
            'created_at' => (string) ($row['created_at'] ?? ''),
            'updated_at' => (string) ($row['updated_at'] ?? ''),
        ];
    }

    private function slugify(string $raw): string
    {
        $slug = strtolower(trim((string) preg_replace('/[^a-zA-Z0-9]+/', '-', $raw), '-'));
        $slug = substr($slug, 0, 72);
        return strlen($slug) >= 3 ? $slug : 'entry-' . ($slug !== '' ? $slug : bin2hex(random_bytes(3)));
    }

    /**
     * @return string[]
     */
    private function normalizeTags(mixed $raw): array
    {
        $items = is_array($raw)
            ? $raw
            : (is_string($raw) ? explode(',', $raw) : []);
        $out = [];
        foreach ($items as $item) {
            if (!is_string($item)) {
                continue;
            }
            $tag = strtolower(trim((string) preg_replace('/[^a-zA-Z0-9._-]+/', '-', $item), '-'));
            $tag = substr($tag, 0, 32);
            if (strlen($tag) >= 2 && !in_array($tag, $out, true)) {
                $out[] = $tag;
                if (count($out) >= 12) {
                    break;
                }
            }
        }
        return $out;
    }

    private function validateSemver(mixed $raw): ?string
    {
        if (!is_string($raw) || trim($raw) === '') {
            return null;
        }
        $trimmed = trim($raw);
        if (preg_match(self::SEMVER_REGEX, $trimmed) !== 1) {
            throw new \InvalidArgumentException(sprintf('Invalid semver version "%s".', $trimmed));
        }
        return ltrim($trimmed, 'vV');
    }

    /**
     * @param array<string, mixed> $actorCtx
     */
    private function extractMemberId(array $actorCtx): ?string
    {
        if (isset($actorCtx['member_id']) && is_string($actorCtx['member_id']) && trim($actorCtx['member_id']) !== '') {
            return strtolower(trim($actorCtx['member_id']));
        }
        if (isset($actorCtx['scope']) && is_array($actorCtx['scope']) && isset($actorCtx['scope']['member_id']) && is_string($actorCtx['scope']['member_id'])) {
            $m = strtolower(trim($actorCtx['scope']['member_id']));
            if ($m !== '') {
                return $m;
            }
        }
        return null;
    }
}
