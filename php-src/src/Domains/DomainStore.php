<?php
declare(strict_types=1);

namespace PapiHost\Domains;

use PapiHost\Core\SqliteConnectionFactory;

/**
 * IONOS-safe SQLite store for dynamic Root Admin domain records.
 *
 * Uses PRAGMA busy_timeout = 5000 and PRAGMA journal_mode = DELETE (NFS-safe)
 * with strictly parameterized PDO queries.
 */
final class DomainStore
{
    private readonly string $sqlitePath;
    private readonly string $journalMode;
    private ?\PDO $pdo = null;

    public function __construct(string $sqlitePath, string $journalMode = 'DELETE')
    {
        $trimmed = trim($sqlitePath);
        if ($trimmed === '' || preg_match('/[\x00-\x1F\x7F]/', $trimmed) === 1) {
            throw new \InvalidArgumentException('Invalid domain SQLite database path.');
        }

        $mode = strtoupper(trim($journalMode));
        if ($mode !== 'DELETE' && $mode !== 'WAL') {
            $mode = 'DELETE';
        }

        $this->sqlitePath = $trimmed;
        $this->journalMode = $mode;
    }

    public function sqlitePath(): string
    {
        return $this->sqlitePath;
    }

    /**
     * Lists all stored domains ordered alphabetically by host.
     *
     * @return DomainRecord[]
     */
    public function listAll(string $search = '', string $modeFilter = ''): array
    {
        $pdo = $this->pdo();
        $where = [];
        $params = [];

        $trimmedSearch = strtolower(trim($search));
        if ($trimmedSearch !== '') {
            $where[] = '(host LIKE :search OR aliases_json LIKE :search OR proxy_target_url LIKE :search OR zip_docroot LIKE :search OR zip_source_url LIKE :search OR plugin_slug LIKE :search OR notes LIKE :search)';
            $params[':search'] = '%' . $trimmedSearch . '%';
        }

        $trimmedMode = strtolower(trim($modeFilter));
        if ($trimmedMode !== '' && in_array($trimmedMode, DomainRecord::ALLOWED_MODES, true)) {
            $where[] = 'mode = :mode';
            $params[':mode'] = $trimmedMode;
        }

        $sql = 'SELECT * FROM domains';
        if ($where !== []) {
            $sql .= ' WHERE ' . implode(' AND ', $where);
        }
        $sql .= ' ORDER BY host ASC';

        $stmt = $pdo->prepare($sql);
        $stmt->execute($params);
        $rows = $stmt->fetchAll(\PDO::FETCH_ASSOC);

        $records = [];
        if (is_array($rows)) {
            foreach ($rows as $row) {
                if (is_array($row)) {
                    $records[] = DomainRecord::fromRow($row);
                }
            }
        }

        return $records;
    }

    public function findByHost(string $host): ?DomainRecord
    {
        $normalized = strtolower(trim($host));
        if ($normalized === '') {
            return null;
        }

        $stmt = $this->pdo()->prepare('SELECT * FROM domains WHERE host = :host LIMIT 1');
        $stmt->execute([':host' => $normalized]);
        $row = $stmt->fetch(\PDO::FETCH_ASSOC);

        return is_array($row) ? DomainRecord::fromRow($row) : null;
    }

    /**
     * Lists all `plugin_site` domains currently bound to a given plugin slug.
     *
     * @return DomainRecord[]
     */
    public function findByPluginSlug(string $slug): array
    {
        $normalized = strtolower(trim($slug));
        if ($normalized === '') {
            return [];
        }
        $stmt = $this->pdo()->prepare('SELECT * FROM domains WHERE mode = :mode AND plugin_slug = :slug ORDER BY host ASC');
        $stmt->execute([
            ':mode' => DomainRecord::MODE_PLUGIN_SITE,
            ':slug' => $normalized,
        ]);
        $rows = $stmt->fetchAll(\PDO::FETCH_ASSOC);
        $records = [];
        if (is_array($rows)) {
            foreach ($rows as $row) {
                if (is_array($row)) {
                    $records[] = DomainRecord::fromRow($row);
                }
            }
        }
        return $records;
    }

    /**
     * Inserts or updates a domain record atomically inside a transaction.
     */
    public function upsert(DomainRecord $record): DomainRecord
    {
        $pdo = $this->pdo();
        $aliasesJson = (string) json_encode(array_values($record->aliases), JSON_UNESCAPED_SLASHES);

        $pdo->beginTransaction();
        try {
            $stmt = $pdo->prepare(
                'INSERT INTO domains (
                    host, enabled, mode, aliases_json, canonical_redirect,
                    cache_public, cache_ttl_sec, seo_allow_bots,
                    html_sha256, html_size_bytes, html_updated_at,
                    proxy_target_url, proxy_path_mode, proxy_rewrite_redirects,
                    proxy_timeout_sec, proxy_max_bytes,
                    zip_docroot, zip_sha256, zip_size_bytes, zip_file_count,
                    zip_updated_at, zip_spa_fallback, zip_source_type, zip_source_url,
                    plugin_slug, plugin_version, plugin_previous_version, plugin_mount_prefix,
                    plugin_dynamic_fallback, plugin_cache_html, plugin_isolated_storage,
                    plugin_safe_mode_static_fallback,
                    notes, created_at, updated_at
                ) VALUES (
                    :host, :enabled, :mode, :aliases_json, :canonical_redirect,
                    :cache_public, :cache_ttl_sec, :seo_allow_bots,
                    :html_sha256, :html_size_bytes, :html_updated_at,
                    :proxy_target_url, :proxy_path_mode, :proxy_rewrite_redirects,
                    :proxy_timeout_sec, :proxy_max_bytes,
                    :zip_docroot, :zip_sha256, :zip_size_bytes, :zip_file_count,
                    :zip_updated_at, :zip_spa_fallback, :zip_source_type, :zip_source_url,
                    :plugin_slug, :plugin_version, :plugin_previous_version, :plugin_mount_prefix,
                    :plugin_dynamic_fallback, :plugin_cache_html, :plugin_isolated_storage,
                    :plugin_safe_mode_static_fallback,
                    :notes, :created_at, :updated_at
                )
                ON CONFLICT(host) DO UPDATE SET
                    enabled = excluded.enabled,
                    mode = excluded.mode,
                    aliases_json = excluded.aliases_json,
                    canonical_redirect = excluded.canonical_redirect,
                    cache_public = excluded.cache_public,
                    cache_ttl_sec = excluded.cache_ttl_sec,
                    seo_allow_bots = excluded.seo_allow_bots,
                    html_sha256 = excluded.html_sha256,
                    html_size_bytes = excluded.html_size_bytes,
                    html_updated_at = excluded.html_updated_at,
                    proxy_target_url = excluded.proxy_target_url,
                    proxy_path_mode = excluded.proxy_path_mode,
                    proxy_rewrite_redirects = excluded.proxy_rewrite_redirects,
                    proxy_timeout_sec = excluded.proxy_timeout_sec,
                    proxy_max_bytes = excluded.proxy_max_bytes,
                    zip_docroot = excluded.zip_docroot,
                    zip_sha256 = excluded.zip_sha256,
                    zip_size_bytes = excluded.zip_size_bytes,
                    zip_file_count = excluded.zip_file_count,
                    zip_updated_at = excluded.zip_updated_at,
                    zip_spa_fallback = excluded.zip_spa_fallback,
                    zip_source_type = excluded.zip_source_type,
                    zip_source_url = excluded.zip_source_url,
                    plugin_slug = excluded.plugin_slug,
                    plugin_version = excluded.plugin_version,
                    plugin_previous_version = excluded.plugin_previous_version,
                    plugin_mount_prefix = excluded.plugin_mount_prefix,
                    plugin_dynamic_fallback = excluded.plugin_dynamic_fallback,
                    plugin_cache_html = excluded.plugin_cache_html,
                    plugin_isolated_storage = excluded.plugin_isolated_storage,
                    plugin_safe_mode_static_fallback = excluded.plugin_safe_mode_static_fallback,
                    notes = excluded.notes,
                    updated_at = excluded.updated_at'
            );

            $stmt->execute([
                ':host' => $record->host,
                ':enabled' => $record->enabled ? 1 : 0,
                ':mode' => $record->mode,
                ':aliases_json' => $aliasesJson,
                ':canonical_redirect' => $record->canonicalRedirect ? 1 : 0,
                ':cache_public' => $record->cachePublic ? 1 : 0,
                ':cache_ttl_sec' => $record->cacheTtlSec,
                ':seo_allow_bots' => $record->seoAllowBots ? 1 : 0,
                ':html_sha256' => $record->htmlSha256,
                ':html_size_bytes' => $record->htmlSizeBytes,
                ':html_updated_at' => $record->htmlUpdatedAt,
                ':proxy_target_url' => $record->proxyTargetUrl,
                ':proxy_path_mode' => $record->proxyPathMode,
                ':proxy_rewrite_redirects' => $record->proxyRewriteRedirects ? 1 : 0,
                ':proxy_timeout_sec' => $record->proxyTimeoutSec,
                ':proxy_max_bytes' => $record->proxyMaxBytes,
                ':zip_docroot' => $record->zipDocroot,
                ':zip_sha256' => $record->zipSha256,
                ':zip_size_bytes' => $record->zipSizeBytes,
                ':zip_file_count' => $record->zipFileCount,
                ':zip_updated_at' => $record->zipUpdatedAt,
                ':zip_spa_fallback' => $record->zipSpaFallback ? 1 : 0,
                ':zip_source_type' => $record->zipSourceType,
                ':zip_source_url' => $record->zipSourceUrl,
                ':plugin_slug' => $record->pluginSlug,
                ':plugin_version' => $record->pluginVersion,
                ':plugin_previous_version' => $record->pluginPreviousVersion,
                ':plugin_mount_prefix' => $record->pluginMountPrefix,
                ':plugin_dynamic_fallback' => $record->pluginDynamicFallback ? 1 : 0,
                ':plugin_cache_html' => $record->pluginCacheHtml ? 1 : 0,
                ':plugin_isolated_storage' => $record->pluginIsolatedStorage,
                ':plugin_safe_mode_static_fallback' => $record->pluginSafeModeStaticFallback ? 1 : 0,
                ':notes' => $record->notes,
                ':created_at' => $record->createdAt,
                ':updated_at' => $record->updatedAt,
            ]);

            $pdo->commit();
        } catch (\Throwable $e) {
            if ($pdo->inTransaction()) {
                $pdo->rollBack();
            }
            throw $e;
        }

        return $this->findByHost($record->host) ?? $record;
    }

    public function updateHtmlMetadata(
        string $host,
        ?string $sha256,
        int $sizeBytes,
        ?string $htmlUpdatedAt,
        string $updatedAt
    ): bool {
        $stmt = $this->pdo()->prepare(
            'UPDATE domains
             SET html_sha256 = :sha256,
                 html_size_bytes = :size_bytes,
                 html_updated_at = :html_updated_at,
                 updated_at = :updated_at
             WHERE host = :host'
        );
        $stmt->execute([
            ':sha256' => $sha256,
            ':size_bytes' => max(0, $sizeBytes),
            ':html_updated_at' => $htmlUpdatedAt,
            ':updated_at' => $updatedAt,
            ':host' => strtolower(trim($host)),
        ]);

        return $stmt->rowCount() > 0;
    }

    public function updateZipMetadata(
        string $host,
        string $zipDocroot,
        ?string $zipSha256,
        int $zipSizeBytes,
        int $zipFileCount,
        ?string $zipUpdatedAt,
        bool $zipSpaFallback,
        string $zipSourceType,
        ?string $zipSourceUrl,
        string $updatedAt
    ): bool {
        $cleanSourceType = in_array($zipSourceType, DomainRecord::ALLOWED_ZIP_SOURCE_TYPES, true)
            ? $zipSourceType
            : DomainRecord::ZIP_SOURCE_UPLOAD;

        $stmt = $this->pdo()->prepare(
            'UPDATE domains
             SET mode = :mode,
                 zip_docroot = :zip_docroot,
                 zip_sha256 = :zip_sha256,
                 zip_size_bytes = :zip_size_bytes,
                 zip_file_count = :zip_file_count,
                 zip_updated_at = :zip_updated_at,
                 zip_spa_fallback = :zip_spa_fallback,
                 zip_source_type = :zip_source_type,
                 zip_source_url = :zip_source_url,
                 updated_at = :updated_at
             WHERE host = :host'
        );
        $stmt->execute([
            ':mode' => DomainRecord::MODE_ZIP_SITE,
            ':zip_docroot' => trim(str_replace('\\', '/', trim($zipDocroot)), '/'),
            ':zip_sha256' => $zipSha256,
            ':zip_size_bytes' => max(0, $zipSizeBytes),
            ':zip_file_count' => max(0, $zipFileCount),
            ':zip_updated_at' => $zipUpdatedAt,
            ':zip_spa_fallback' => $zipSpaFallback ? 1 : 0,
            ':zip_source_type' => $cleanSourceType,
            ':zip_source_url' => $zipSourceUrl,
            ':updated_at' => $updatedAt,
            ':host' => strtolower(trim($host)),
        ]);

        return $stmt->rowCount() > 0;
    }

    public function updateZipDocroot(
        string $host,
        string $zipDocroot,
        int $zipFileCount,
        bool $zipSpaFallback,
        string $zipUpdatedAt,
        string $updatedAt
    ): bool {
        $stmt = $this->pdo()->prepare(
            'UPDATE domains
             SET zip_docroot = :zip_docroot,
                 zip_file_count = :zip_file_count,
                 zip_spa_fallback = :zip_spa_fallback,
                 zip_updated_at = :zip_updated_at,
                 updated_at = :updated_at
             WHERE host = :host'
        );
        $stmt->execute([
            ':zip_docroot' => trim(str_replace('\\', '/', trim($zipDocroot)), '/'),
            ':zip_file_count' => max(0, $zipFileCount),
            ':zip_spa_fallback' => $zipSpaFallback ? 1 : 0,
            ':zip_updated_at' => $zipUpdatedAt,
            ':updated_at' => $updatedAt,
            ':host' => strtolower(trim($host)),
        ]);

        return $stmt->rowCount() > 0;
    }

    public function delete(string $host): bool
    {
        $stmt = $this->pdo()->prepare('DELETE FROM domains WHERE host = :host');
        $stmt->execute([':host' => strtolower(trim($host))]);
        return $stmt->rowCount() > 0;
    }

    public function pdo(): \PDO
    {
        if ($this->pdo instanceof \PDO) {
            return $this->pdo;
        }

        $pdo = SqliteConnectionFactory::open(
            $this->sqlitePath,
            $this->journalMode,
            5000,
            'NORMAL',
            null,
            'PHP extension pdo_sqlite is required for multi-domain management.'
        );

        $pdo->exec(
            'CREATE TABLE IF NOT EXISTS domains (
                host TEXT PRIMARY KEY,
                enabled INTEGER NOT NULL DEFAULT 1,
                mode TEXT NOT NULL DEFAULT "single_html",
                aliases_json TEXT NOT NULL DEFAULT "[]",
                canonical_redirect INTEGER NOT NULL DEFAULT 1,
                cache_public INTEGER NOT NULL DEFAULT 1,
                cache_ttl_sec INTEGER NOT NULL DEFAULT 3600,
                seo_allow_bots INTEGER NOT NULL DEFAULT 0,
                html_sha256 TEXT NULL,
                html_size_bytes INTEGER NOT NULL DEFAULT 0,
                html_updated_at TEXT NULL,
                proxy_target_url TEXT NULL,
                proxy_path_mode TEXT NOT NULL DEFAULT "passthrough",
                proxy_rewrite_redirects INTEGER NOT NULL DEFAULT 1,
                proxy_timeout_sec INTEGER NOT NULL DEFAULT 12,
                proxy_max_bytes INTEGER NOT NULL DEFAULT 5242880,
                zip_docroot TEXT NOT NULL DEFAULT "",
                zip_sha256 TEXT NULL,
                zip_size_bytes INTEGER NOT NULL DEFAULT 0,
                zip_file_count INTEGER NOT NULL DEFAULT 0,
                zip_updated_at TEXT NULL,
                zip_spa_fallback INTEGER NOT NULL DEFAULT 0,
                zip_source_type TEXT NOT NULL DEFAULT "upload",
                zip_source_url TEXT NULL,
                plugin_slug TEXT NULL,
                plugin_version TEXT NULL,
                plugin_previous_version TEXT NULL,
                plugin_mount_prefix TEXT NOT NULL DEFAULT "/api",
                plugin_dynamic_fallback INTEGER NOT NULL DEFAULT 0,
                plugin_cache_html INTEGER NOT NULL DEFAULT 0,
                plugin_isolated_storage TEXT NOT NULL DEFAULT "per_domain",
                plugin_safe_mode_static_fallback INTEGER NOT NULL DEFAULT 0,
                notes TEXT NOT NULL DEFAULT "",
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            )'
        );

        $this->migrateSchema($pdo);

        $pdo->exec('CREATE INDEX IF NOT EXISTS idx_domains_mode_enabled ON domains (mode, enabled)');

        $this->pdo = $pdo;
        return $this->pdo;
    }

    /**
     * Idempotently adds Phase 2 zip_site and Phase 3 plugin_site columns to pre-existing
     * domains.sqlite files without dropping tables or mutating existing rows.
     */
    private function migrateSchema(\PDO $pdo): void
    {
        SqliteConnectionFactory::ensureColumns($pdo, 'domains', [
            'zip_docroot' => 'TEXT NOT NULL DEFAULT ""',
            'zip_sha256' => 'TEXT NULL',
            'zip_size_bytes' => 'INTEGER NOT NULL DEFAULT 0',
            'zip_file_count' => 'INTEGER NOT NULL DEFAULT 0',
            'zip_updated_at' => 'TEXT NULL',
            'zip_spa_fallback' => 'INTEGER NOT NULL DEFAULT 0',
            'zip_source_type' => 'TEXT NOT NULL DEFAULT "upload"',
            'zip_source_url' => 'TEXT NULL',
            'plugin_slug' => 'TEXT NULL',
            'plugin_version' => 'TEXT NULL',
            'plugin_previous_version' => 'TEXT NULL',
            'plugin_mount_prefix' => 'TEXT NOT NULL DEFAULT "/api"',
            'plugin_dynamic_fallback' => 'INTEGER NOT NULL DEFAULT 0',
            'plugin_cache_html' => 'INTEGER NOT NULL DEFAULT 0',
            'plugin_isolated_storage' => 'TEXT NOT NULL DEFAULT "per_domain"',
            'plugin_safe_mode_static_fallback' => 'INTEGER NOT NULL DEFAULT 0',
        ]);
    }
}
