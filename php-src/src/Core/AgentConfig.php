<?php
declare(strict_types=1);

namespace PapiHost\Core;

use PapiHost\Cache\CacheSecurityException;
use PapiHost\Cache\SafePath;

/**
 * Typed configuration resolver for shared PapiHost runtime directories and host policies.
 *
 * Eliminates repeated array lookups for `domains_manager.storage_dir`, `data_dir`,
 * and `management_hosts` across handlers and domain managers.
 */
final class AgentConfig
{
    private function __construct()
    {
    }

    /**
     * Resolves the private storage directory for per-domain HTML, ZIP sites, and form data.
     *
     * @param array<string, mixed> $config
     */
    public static function domainsStorageDir(array $config): string
    {
        $defaultDir = defined('PAPIHOST_STORAGE_DIR')
            ? rtrim((string) PAPIHOST_STORAGE_DIR, '/\\') . DIRECTORY_SEPARATOR . 'domains'
            : dirname(__DIR__, 2) . DIRECTORY_SEPARATOR . 'storage' . DIRECTORY_SEPARATOR . 'domains';

        $dmCfg = is_array($config['domains_manager'] ?? null) ? $config['domains_manager'] : [];
        if (is_string($dmCfg['storage_dir'] ?? null) && trim($dmCfg['storage_dir']) !== '') {
            return rtrim(trim($dmCfg['storage_dir']), '/\\');
        }

        return $defaultDir;
    }

    /**
     * Resolves the private data directory (`storage/data`) for SQLite databases and audit logs.
     *
     * @param array<string, mixed> $config
     */
    public static function dataDir(array $config): string
    {
        $defaultDir = defined('PAPIHOST_STORAGE_DIR')
            ? rtrim((string) PAPIHOST_STORAGE_DIR, '/\\') . DIRECTORY_SEPARATOR . 'data'
            : dirname(__DIR__, 2) . DIRECTORY_SEPARATOR . 'storage' . DIRECTORY_SEPARATOR . 'data';

        if (is_string($config['data_dir'] ?? null) && trim($config['data_dir']) !== '') {
            return rtrim(trim($config['data_dir']), '/\\');
        }

        return $defaultDir;
    }

    /**
     * Returns all valid sanitized management hostnames configured in `management_hosts`.
     *
     * @param array<string, mixed> $config
     * @return string[]
     */
    public static function managementHosts(array $config): array
    {
        $raw = $config['management_hosts'] ?? [];
        if (!is_array($raw)) {
            return [];
        }

        $result = [];
        foreach ($raw as $entry) {
            if (!is_string($entry) || trim($entry) === '') {
                continue;
            }
            try {
                $result[] = SafePath::sanitizeHost($entry);
            } catch (CacheSecurityException) {
                // Skip malformed static entries
            }
        }

        return array_values(array_unique($result));
    }

    /**
     * Returns true when the request's HTTP_HOST is authorized to access management routes
     * (`/mcp`, `/api/*`, `/workspace/*`, `/forms-builder`). When `management_hosts` is empty,
     * preserves backward-compatible access on all hosts.
     *
     * @param array<string, mixed> $config
     * @param array<string, mixed> $server
     */
    public static function isManagementHost(array $config, array $server): bool
    {
        $allowed = self::managementHosts($config);
        if ($allowed === []) {
            return true;
        }

        $rawHost = trim((string) ($server['HTTP_HOST'] ?? ''));
        if ($rawHost === '') {
            return false;
        }

        try {
            $host = SafePath::sanitizeHost($rawHost);
        } catch (CacheSecurityException) {
            return false;
        }

        return in_array($host, $allowed, true);
    }
}
