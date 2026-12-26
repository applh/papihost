<?php
declare(strict_types=1);

namespace PapiHost\Plugins;

use PapiHost\Core\SqliteConnectionFactory;

/**
 * SQLite-backed plugin registry, audit event log, and isolated per-plugin KV store.
 *
 * Stored strictly outside `public/` at `storage/data/plugins.sqlite`.
 */
final class PluginStore
{
    private readonly string $dbPath;
    private readonly int $maxRuntimeErrors;
    private ?\PDO $pdo = null;

    public function __construct(string $dbPath, int $maxRuntimeErrors = 5)
    {
        $this->dbPath = $dbPath;
        $this->maxRuntimeErrors = max(1, min(100, $maxRuntimeErrors));
    }

    private function pdo(): \PDO
    {
        if ($this->pdo !== null) {
            return $this->pdo;
        }

        $pdo = SqliteConnectionFactory::open(
            $this->dbPath,
            'DELETE',
            5000,
            'NORMAL',
            0640,
            'PHP extension pdo_sqlite is required for the PapiHost plugin system.'
        );

        $pdo->exec(
            'CREATE TABLE IF NOT EXISTS plugins (
                slug TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                active_version TEXT NOT NULL,
                previous_version TEXT,
                installed_versions_json TEXT NOT NULL DEFAULT "[]",
                enabled INTEGER NOT NULL DEFAULT 0,
                source_type TEXT NOT NULL DEFAULT "upload",
                source_url TEXT NOT NULL DEFAULT "",
                source_ref TEXT NOT NULL DEFAULT "",
                source_subpath TEXT NOT NULL DEFAULT "",
                sha256 TEXT NOT NULL DEFAULT "",
                signature_status TEXT NOT NULL DEFAULT "unsigned",
                signature_key_id TEXT NOT NULL DEFAULT "",
                domain_scope_mode TEXT NOT NULL DEFAULT "all",
                scoped_domains_json TEXT NOT NULL DEFAULT "[]",
                manifest_json TEXT NOT NULL,
                settings_json TEXT NOT NULL DEFAULT "{}",
                scan_report_json TEXT NOT NULL DEFAULT "{}",
                error_count INTEGER NOT NULL DEFAULT 0,
                last_error TEXT NOT NULL DEFAULT "",
                installed_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            )'
        );

        // Safe additive column migrations for pre-existing plugins.sqlite databases
        $existingCols = [];
        $colStmt = $pdo->query('PRAGMA table_info(plugins)');
        if ($colStmt !== false) {
            foreach ($colStmt->fetchAll() as $colRow) {
                $existingCols[(string) ($colRow['name'] ?? '')] = true;
            }
        }
        $migrations = [
            'signature_status' => 'ALTER TABLE plugins ADD COLUMN signature_status TEXT NOT NULL DEFAULT "unsigned"',
            'signature_key_id' => 'ALTER TABLE plugins ADD COLUMN signature_key_id TEXT NOT NULL DEFAULT ""',
            'domain_scope_mode' => 'ALTER TABLE plugins ADD COLUMN domain_scope_mode TEXT NOT NULL DEFAULT "all"',
            'scoped_domains_json' => 'ALTER TABLE plugins ADD COLUMN scoped_domains_json TEXT NOT NULL DEFAULT "[]"',
        ];
        foreach ($migrations as $col => $ddl) {
            if (!isset($existingCols[$col])) {
                $pdo->exec($ddl);
            }
        }

        $pdo->exec(
            'CREATE TABLE IF NOT EXISTS plugin_domain_overrides (
                slug TEXT NOT NULL,
                domain TEXT NOT NULL,
                enabled INTEGER,
                settings_json TEXT NOT NULL DEFAULT "{}",
                updated_at TEXT NOT NULL,
                PRIMARY KEY (slug, domain)
            )'
        );

        $pdo->exec(
            'CREATE TABLE IF NOT EXISTS plugin_events (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                slug TEXT NOT NULL,
                event TEXT NOT NULL,
                actor TEXT NOT NULL DEFAULT "admin",
                details_json TEXT NOT NULL DEFAULT "{}",
                created_at TEXT NOT NULL
            )'
        );
        $pdo->exec('CREATE INDEX IF NOT EXISTS idx_plugin_events_slug_created ON plugin_events(slug, created_at DESC)');

        $pdo->exec(
            'CREATE TABLE IF NOT EXISTS plugin_kv (
                slug TEXT NOT NULL,
                kv_key TEXT NOT NULL,
                kv_value TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                PRIMARY KEY (slug, kv_key)
            )'
        );

        $this->pdo = $pdo;
        return $this->pdo;
    }

    /**
     * @return array<int, array<string, mixed>>
     */
    public function listPlugins(string $status = 'all', string $search = ''): array
    {
        $sql = 'SELECT * FROM plugins';
        $where = [];
        $params = [];

        if ($status === 'enabled') {
            $where[] = 'enabled = 1';
        } elseif ($status === 'disabled') {
            $where[] = 'enabled = 0';
        }

        $q = strtolower(trim($search));
        if ($q !== '') {
            $where[] = '(LOWER(slug) LIKE ? OR LOWER(name) LIKE ? OR LOWER(manifest_json) LIKE ?)';
            $like = '%' . $q . '%';
            $params[] = $like;
            $params[] = $like;
            $params[] = $like;
        }

        if ($where !== []) {
            $sql .= ' WHERE ' . implode(' AND ', $where);
        }
        $sql .= ' ORDER BY enabled DESC, slug ASC';

        $stmt = $this->pdo()->prepare($sql);
        $stmt->execute($params);
        $rows = $stmt->fetchAll();

        return array_map(fn(array $row): array => $this->hydrateRow($row), $rows);
    }

    /**
     * @return ?array<string, mixed>
     */
    public function getPlugin(string $slug): ?array
    {
        $stmt = $this->pdo()->prepare('SELECT * FROM plugins WHERE slug = ? LIMIT 1');
        $stmt->execute([$slug]);
        $row = $stmt->fetch();
        return is_array($row) ? $this->hydrateRow($row) : null;
    }

    /**
     * @param array<string, mixed> $record
     */
    public function upsertPlugin(array $record): void
    {
        $now = gmdate('c');
        $scopeMode = ($record['domain_scope_mode'] ?? 'all') === 'allowlist' ? 'allowlist' : 'all';
        $scopedDomains = is_array($record['scoped_domains'] ?? null)
            ? array_values(array_unique(array_filter(array_map([self::class, 'normalizeDomain'], $record['scoped_domains']))))
            : [];

        $stmt = $this->pdo()->prepare(
            'INSERT INTO plugins (
                slug, name, active_version, previous_version, installed_versions_json,
                enabled, source_type, source_url, source_ref, source_subpath, sha256,
                signature_status, signature_key_id, domain_scope_mode, scoped_domains_json,
                manifest_json, settings_json, scan_report_json, error_count, last_error,
                installed_at, updated_at
            ) VALUES (
                :slug, :name, :active_version, :previous_version, :installed_versions_json,
                :enabled, :source_type, :source_url, :source_ref, :source_subpath, :sha256,
                :signature_status, :signature_key_id, :domain_scope_mode, :scoped_domains_json,
                :manifest_json, :settings_json, :scan_report_json, :error_count, :last_error,
                :installed_at, :updated_at
            )
            ON CONFLICT(slug) DO UPDATE SET
                name = excluded.name,
                active_version = excluded.active_version,
                previous_version = excluded.previous_version,
                installed_versions_json = excluded.installed_versions_json,
                enabled = excluded.enabled,
                source_type = excluded.source_type,
                source_url = excluded.source_url,
                source_ref = excluded.source_ref,
                source_subpath = excluded.source_subpath,
                sha256 = excluded.sha256,
                signature_status = excluded.signature_status,
                signature_key_id = excluded.signature_key_id,
                domain_scope_mode = excluded.domain_scope_mode,
                scoped_domains_json = excluded.scoped_domains_json,
                manifest_json = excluded.manifest_json,
                settings_json = excluded.settings_json,
                scan_report_json = excluded.scan_report_json,
                error_count = excluded.error_count,
                last_error = excluded.last_error,
                updated_at = excluded.updated_at'
        );

        $stmt->execute([
            ':slug' => (string) $record['slug'],
            ':name' => (string) $record['name'],
            ':active_version' => (string) $record['active_version'],
            ':previous_version' => $record['previous_version'] !== null ? (string) $record['previous_version'] : null,
            ':installed_versions_json' => json_encode($record['installed_versions'] ?? [], JSON_UNESCAPED_SLASHES),
            ':enabled' => !empty($record['enabled']) ? 1 : 0,
            ':source_type' => (string) ($record['source_type'] ?? 'upload'),
            ':source_url' => (string) ($record['source_url'] ?? ''),
            ':source_ref' => (string) ($record['source_ref'] ?? ''),
            ':source_subpath' => (string) ($record['source_subpath'] ?? ''),
            ':sha256' => (string) ($record['sha256'] ?? ''),
            ':signature_status' => (string) ($record['signature_status'] ?? 'unsigned'),
            ':signature_key_id' => (string) ($record['signature_key_id'] ?? ''),
            ':domain_scope_mode' => $scopeMode,
            ':scoped_domains_json' => json_encode($scopedDomains, JSON_UNESCAPED_SLASHES),
            ':manifest_json' => json_encode($record['manifest'] ?? [], JSON_UNESCAPED_SLASHES),
            ':settings_json' => json_encode($record['settings'] ?? [], JSON_UNESCAPED_SLASHES),
            ':scan_report_json' => json_encode($record['scan_report'] ?? [], JSON_UNESCAPED_SLASHES),
            ':error_count' => (int) ($record['error_count'] ?? 0),
            ':last_error' => (string) ($record['last_error'] ?? ''),
            ':installed_at' => (string) ($record['installed_at'] ?? $now),
            ':updated_at' => $now,
        ]);
    }

    /**
     * Updates a plugin's host-wide vs allowlisted domain scope.
     *
     * @param string[] $domains
     */
    public function updateDomainScope(string $slug, string $mode, array $domains): void
    {
        $cleanMode = $mode === 'allowlist' ? 'allowlist' : 'all';
        $cleanDomains = array_values(array_unique(array_filter(array_map([self::class, 'normalizeDomain'], $domains))));
        $stmt = $this->pdo()->prepare(
            'UPDATE plugins SET domain_scope_mode = ?, scoped_domains_json = ?, updated_at = ? WHERE slug = ?'
        );
        $stmt->execute([
            $cleanMode,
            json_encode($cleanDomains, JSON_UNESCAPED_SLASHES),
            gmdate('c'),
            $slug,
        ]);
    }

    /**
     * Upserts a per-domain enablement and/or settings override for a plugin.
     *
     * @param ?bool $enabled null = inherit host scope, true = force enabled, false = force disabled
     * @param array<string, mixed> $settings
     */
    public function upsertDomainOverride(string $slug, string $domain, ?bool $enabled, array $settings): void
    {
        $cleanDomain = self::normalizeDomain($domain);
        if ($cleanDomain === '') {
            throw new \InvalidArgumentException('Invalid domain hostname for plugin override.');
        }

        $stmt = $this->pdo()->prepare(
            'INSERT INTO plugin_domain_overrides (slug, domain, enabled, settings_json, updated_at)
             VALUES (?, ?, ?, ?, ?)
             ON CONFLICT(slug, domain) DO UPDATE SET
                 enabled = excluded.enabled,
                 settings_json = excluded.settings_json,
                 updated_at = excluded.updated_at'
        );
        $stmt->execute([
            $slug,
            $cleanDomain,
            $enabled === null ? null : ($enabled ? 1 : 0),
            json_encode($settings, JSON_UNESCAPED_SLASHES),
            gmdate('c'),
        ]);
    }

    public function deleteDomainOverride(string $slug, string $domain): void
    {
        $cleanDomain = self::normalizeDomain($domain);
        if ($cleanDomain === '') {
            return;
        }
        $stmt = $this->pdo()->prepare('DELETE FROM plugin_domain_overrides WHERE slug = ? AND domain = ?');
        $stmt->execute([$slug, $cleanDomain]);
    }

    /**
     * @return array<string, array{domain: string, enabled: ?bool, settings: array<string, mixed>, updated_at: string}>
     */
    public function listDomainOverrides(string $slug): array
    {
        $stmt = $this->pdo()->prepare(
            'SELECT domain, enabled, settings_json, updated_at FROM plugin_domain_overrides WHERE slug = ? ORDER BY domain ASC'
        );
        $stmt->execute([$slug]);
        $out = [];
        foreach ($stmt->fetchAll() as $row) {
            $dom = (string) $row['domain'];
            $decoded = json_decode((string) ($row['settings_json'] ?? '{}'), true);
            $out[$dom] = [
                'domain' => $dom,
                'enabled' => $row['enabled'] === null ? null : ((int) $row['enabled'] === 1),
                'settings' => is_array($decoded) ? $decoded : [],
                'updated_at' => (string) ($row['updated_at'] ?? ''),
            ];
        }
        return $out;
    }

    public static function normalizeDomain(mixed $raw): string
    {
        $host = strtolower(trim((string) $raw));
        $host = preg_replace('/:\d+$/', '', $host) ?? $host;
        $host = rtrim($host, '.');
        if ($host === '' || strlen($host) > 253) {
            return '';
        }
        if (preg_match('/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/', $host) !== 1) {
            return '';
        }
        return $host;
    }

    public function setEnabled(string $slug, bool $enabled, bool $resetErrors = false): void
    {
        if ($resetErrors) {
            $stmt = $this->pdo()->prepare(
                'UPDATE plugins SET enabled = ?, error_count = 0, last_error = "", updated_at = ? WHERE slug = ?'
            );
            $stmt->execute([$enabled ? 1 : 0, gmdate('c'), $slug]);
            return;
        }
        $stmt = $this->pdo()->prepare('UPDATE plugins SET enabled = ?, updated_at = ? WHERE slug = ?');
        $stmt->execute([$enabled ? 1 : 0, gmdate('c'), $slug]);
    }

    /**
     * @param array<string, mixed> $settings
     */
    public function updateSettings(string $slug, array $settings): void
    {
        $stmt = $this->pdo()->prepare('UPDATE plugins SET settings_json = ?, updated_at = ? WHERE slug = ?');
        $stmt->execute([json_encode($settings, JSON_UNESCAPED_SLASHES), gmdate('c'), $slug]);
    }

    public function deletePlugin(string $slug, bool $purgeKv = false): void
    {
        $pdo = $this->pdo();
        $stmt = $pdo->prepare('DELETE FROM plugins WHERE slug = ?');
        $stmt->execute([$slug]);
        $ovStmt = $pdo->prepare('DELETE FROM plugin_domain_overrides WHERE slug = ?');
        $ovStmt->execute([$slug]);
        if ($purgeKv) {
            $kvStmt = $pdo->prepare('DELETE FROM plugin_kv WHERE slug = ?');
            $kvStmt->execute([$slug]);
        }
    }

    /**
     * Increments runtime error counter and auto-disables the plugin once threshold is reached.
     *
     * @return array{error_count: int, auto_disabled: bool}
     */
    public function recordRuntimeError(string $slug, string $errorMessage): array
    {
        $plugin = $this->getPlugin($slug);
        if ($plugin === null) {
            return ['error_count' => 0, 'auto_disabled' => false];
        }

        $nextCount = ((int) $plugin['error_count']) + 1;
        $autoDisabled = $nextCount >= $this->maxRuntimeErrors;
        $truncated = mb_substr($errorMessage, 0, 500);

        $stmt = $this->pdo()->prepare(
            'UPDATE plugins SET error_count = ?, last_error = ?, enabled = CASE WHEN ? = 1 THEN 0 ELSE enabled END, updated_at = ? WHERE slug = ?'
        );
        $stmt->execute([$nextCount, $truncated, $autoDisabled ? 1 : 0, gmdate('c'), $slug]);

        $this->appendEvent(
            $slug,
            $autoDisabled ? 'circuit_breaker_disabled' : 'runtime_error',
            'runtime',
            ['error_count' => $nextCount, 'message' => $truncated]
        );

        return ['error_count' => $nextCount, 'auto_disabled' => $autoDisabled];
    }

    /**
     * @param array<string, mixed> $details
     */
    public function appendEvent(string $slug, string $event, string $actor = 'admin', array $details = []): void
    {
        $stmt = $this->pdo()->prepare(
            'INSERT INTO plugin_events (slug, event, actor, details_json, created_at) VALUES (?, ?, ?, ?, ?)'
        );
        $stmt->execute([
            $slug,
            $event,
            $actor,
            json_encode($details, JSON_UNESCAPED_SLASHES),
            gmdate('c'),
        ]);
    }

    /**
     * @return array<int, array<string, mixed>>
     */
    public function listEvents(?string $slug = null, int $limit = 50): array
    {
        $bounded = max(1, min(200, $limit));
        if ($slug !== null && trim($slug) !== '') {
            $stmt = $this->pdo()->prepare(
                'SELECT id, slug, event, actor, details_json, created_at FROM plugin_events WHERE slug = ? ORDER BY id DESC LIMIT ?'
            );
            $stmt->execute([trim($slug), $bounded]);
        } else {
            $stmt = $this->pdo()->prepare(
                'SELECT id, slug, event, actor, details_json, created_at FROM plugin_events ORDER BY id DESC LIMIT ?'
            );
            $stmt->execute([$bounded]);
        }

        $rows = $stmt->fetchAll();
        return array_map(static function (array $row): array {
            $decoded = json_decode((string) ($row['details_json'] ?? '{}'), true);
            return [
                'id' => (int) $row['id'],
                'slug' => (string) $row['slug'],
                'event' => (string) $row['event'],
                'actor' => (string) $row['actor'],
                'details' => is_array($decoded) ? $decoded : [],
                'created_at' => (string) $row['created_at'],
            ];
        }, $rows);
    }

    public function kvGet(string $slug, string $key): mixed
    {
        $stmt = $this->pdo()->prepare('SELECT kv_value FROM plugin_kv WHERE slug = ? AND kv_key = ? LIMIT 1');
        $stmt->execute([$slug, $key]);
        $row = $stmt->fetch();
        if (!is_array($row)) {
            return null;
        }
        $decoded = json_decode((string) $row['kv_value'], true);
        return json_last_error() === JSON_ERROR_NONE ? $decoded : (string) $row['kv_value'];
    }

    public function kvSet(string $slug, string $key, mixed $value): void
    {
        $encoded = json_encode($value, JSON_UNESCAPED_SLASHES);
        if (!is_string($encoded) || strlen($encoded) > 131072) {
            throw new \InvalidArgumentException('Plugin KV value cannot be serialized or exceeds 128 KB.');
        }

        $stmt = $this->pdo()->prepare(
            'INSERT INTO plugin_kv (slug, kv_key, kv_value, updated_at) VALUES (?, ?, ?, ?)
             ON CONFLICT(slug, kv_key) DO UPDATE SET kv_value = excluded.kv_value, updated_at = excluded.updated_at'
        );
        $stmt->execute([$slug, $key, $encoded, gmdate('c')]);
    }

    public function kvDelete(string $slug, string $key): void
    {
        $stmt = $this->pdo()->prepare('DELETE FROM plugin_kv WHERE slug = ? AND kv_key = ?');
        $stmt->execute([$slug, $key]);
    }

    /**
     * @return array<string, mixed>
     */
    public function kvList(string $slug, string $prefix = ''): array
    {
        if ($prefix !== '') {
            $stmt = $this->pdo()->prepare(
                'SELECT kv_key, kv_value FROM plugin_kv WHERE slug = ? AND kv_key LIKE ? ORDER BY kv_key ASC LIMIT 200'
            );
            $stmt->execute([$slug, $prefix . '%']);
        } else {
            $stmt = $this->pdo()->prepare(
                'SELECT kv_key, kv_value FROM plugin_kv WHERE slug = ? ORDER BY kv_key ASC LIMIT 200'
            );
            $stmt->execute([$slug]);
        }

        $result = [];
        foreach ($stmt->fetchAll() as $row) {
            $decoded = json_decode((string) $row['kv_value'], true);
            $result[(string) $row['kv_key']] = json_last_error() === JSON_ERROR_NONE ? $decoded : (string) $row['kv_value'];
        }
        return $result;
    }

    /**
     * Deletes all domain-scoped KV entries (`__dom:<domain>:*`) for a plugin and domain.
     */
    public function kvPurgeDomain(string $slug, string $domain): int
    {
        $cleanDomain = self::normalizeDomain($domain);
        if ($cleanDomain === '') {
            return 0;
        }
        $stmt = $this->pdo()->prepare('DELETE FROM plugin_kv WHERE slug = ? AND kv_key LIKE ?');
        $stmt->execute([$slug, '__dom:' . $cleanDomain . ':%']);
        return $stmt->rowCount();
    }

    /**
     * Removes all per-domain plugin overrides associated with a deleted domain.
     */
    public function deleteAllDomainOverridesForHost(string $domain): int
    {
        $cleanDomain = self::normalizeDomain($domain);
        if ($cleanDomain === '') {
            return 0;
        }
        $stmt = $this->pdo()->prepare('DELETE FROM plugin_domain_overrides WHERE domain = ?');
        $stmt->execute([$cleanDomain]);
        return $stmt->rowCount();
    }

    /**
     * @param array<string, mixed> $row
     * @return array<string, mixed>
     */
    private function hydrateRow(array $row): array
    {
        $manifest = json_decode((string) ($row['manifest_json'] ?? '{}'), true);
        $settings = json_decode((string) ($row['settings_json'] ?? '{}'), true);
        $scanReport = json_decode((string) ($row['scan_report_json'] ?? '{}'), true);
        $versions = json_decode((string) ($row['installed_versions_json'] ?? '[]'), true);
        $scopedDomains = json_decode((string) ($row['scoped_domains_json'] ?? '[]'), true);
        $slug = (string) $row['slug'];

        return [
            'slug' => $slug,
            'name' => (string) $row['name'],
            'active_version' => (string) $row['active_version'],
            'previous_version' => $row['previous_version'] !== null && $row['previous_version'] !== ''
                ? (string) $row['previous_version']
                : null,
            'installed_versions' => is_array($versions) ? $versions : [],
            'enabled' => ((int) ($row['enabled'] ?? 0)) === 1,
            'source_type' => (string) ($row['source_type'] ?? 'upload'),
            'source_url' => (string) ($row['source_url'] ?? ''),
            'source_ref' => (string) ($row['source_ref'] ?? ''),
            'source_subpath' => (string) ($row['source_subpath'] ?? ''),
            'sha256' => (string) ($row['sha256'] ?? ''),
            'signature_status' => (string) ($row['signature_status'] ?? 'unsigned'),
            'signature_key_id' => (string) ($row['signature_key_id'] ?? ''),
            'domain_scope_mode' => (($row['domain_scope_mode'] ?? 'all') === 'allowlist') ? 'allowlist' : 'all',
            'scoped_domains' => is_array($scopedDomains) ? $scopedDomains : [],
            'domain_overrides' => $this->listDomainOverrides($slug),
            'manifest' => is_array($manifest) ? $manifest : [],
            'settings' => is_array($settings) ? $settings : [],
            'scan_report' => is_array($scanReport) ? $scanReport : [],
            'error_count' => (int) ($row['error_count'] ?? 0),
            'last_error' => (string) ($row['last_error'] ?? ''),
            'installed_at' => (string) ($row['installed_at'] ?? ''),
            'updated_at' => (string) ($row['updated_at'] ?? ''),
        ];
    }
}
