<?php
declare(strict_types=1);

namespace PapiHost\Domains;

/**
 * Immutable value object representing a dynamically managed domain record.
 */
final class DomainRecord
{
    public const MODE_SINGLE_HTML = 'single_html';
    public const MODE_PROXY = 'proxy';
    public const MODE_ZIP_SITE = 'zip_site';
    public const MODE_PLUGIN_SITE = 'plugin_site';

    public const PATH_MODE_PASSTHROUGH = 'passthrough';
    public const PATH_MODE_ROOT_ONLY = 'root_only';

    public const ZIP_SOURCE_UPLOAD = 'upload';
    public const ZIP_SOURCE_GITHUB = 'github';
    public const ZIP_SOURCE_URL = 'url';

    /** @var string[] */
    public const ALLOWED_MODES = [
        self::MODE_SINGLE_HTML,
        self::MODE_PROXY,
        self::MODE_ZIP_SITE,
        self::MODE_PLUGIN_SITE,
    ];

    /** @var string[] */
    public const ALLOWED_PROXY_PATH_MODES = [
        self::PATH_MODE_PASSTHROUGH,
        self::PATH_MODE_ROOT_ONLY,
    ];

    /** @var string[] */
    public const ALLOWED_ZIP_SOURCE_TYPES = [
        self::ZIP_SOURCE_UPLOAD,
        self::ZIP_SOURCE_GITHUB,
        self::ZIP_SOURCE_URL,
    ];

    /**
     * @param string[] $aliases
     */
    public function __construct(
        public readonly string $host,
        public readonly bool $enabled,
        public readonly string $mode,
        public readonly array $aliases,
        public readonly bool $canonicalRedirect,
        public readonly bool $cachePublic,
        public readonly int $cacheTtlSec,
        public readonly bool $seoAllowBots,
        public readonly ?string $htmlSha256,
        public readonly int $htmlSizeBytes,
        public readonly ?string $htmlUpdatedAt,
        public readonly ?string $proxyTargetUrl,
        public readonly string $proxyPathMode,
        public readonly bool $proxyRewriteRedirects,
        public readonly int $proxyTimeoutSec,
        public readonly int $proxyMaxBytes,
        public readonly string $notes,
        public readonly string $createdAt,
        public readonly string $updatedAt,
        public readonly string $zipDocroot = '',
        public readonly ?string $zipSha256 = null,
        public readonly int $zipSizeBytes = 0,
        public readonly int $zipFileCount = 0,
        public readonly ?string $zipUpdatedAt = null,
        public readonly bool $zipSpaFallback = false,
        public readonly string $zipSourceType = self::ZIP_SOURCE_UPLOAD,
        public readonly ?string $zipSourceUrl = null,
        public readonly ?string $pluginSlug = null,
        public readonly ?string $pluginVersion = null,
        public readonly ?string $pluginPreviousVersion = null,
        public readonly string $pluginMountPrefix = '/api',
        public readonly bool $pluginDynamicFallback = false,
        public readonly bool $pluginCacheHtml = false,
        public readonly string $pluginIsolatedStorage = 'per_domain',
        public readonly bool $pluginSafeModeStaticFallback = false
    ) {
    }

    /**
     * Hydrates a DomainRecord from a SQLite row.
     *
     * @param array<string, mixed> $row
     */
    public static function fromRow(array $row): self
    {
        $aliases = [];
        $rawAliases = $row['aliases_json'] ?? '[]';
        if (is_string($rawAliases) && trim($rawAliases) !== '') {
            $decoded = json_decode($rawAliases, true);
            if (is_array($decoded)) {
                foreach ($decoded as $alias) {
                    if (is_string($alias) && trim($alias) !== '') {
                        $aliases[] = strtolower(trim($alias));
                    }
                }
            }
        }

        $mode = (string) ($row['mode'] ?? self::MODE_SINGLE_HTML);
        if (!in_array($mode, self::ALLOWED_MODES, true)) {
            $mode = self::MODE_SINGLE_HTML;
        }

        $pathMode = (string) ($row['proxy_path_mode'] ?? self::PATH_MODE_PASSTHROUGH);
        if (!in_array($pathMode, self::ALLOWED_PROXY_PATH_MODES, true)) {
            $pathMode = self::PATH_MODE_PASSTHROUGH;
        }

        $proxyTarget = isset($row['proxy_target_url']) && is_string($row['proxy_target_url']) && trim($row['proxy_target_url']) !== ''
            ? trim($row['proxy_target_url'])
            : null;

        $htmlSha256 = isset($row['html_sha256']) && is_string($row['html_sha256']) && trim($row['html_sha256']) !== ''
            ? trim($row['html_sha256'])
            : null;

        $htmlUpdatedAt = isset($row['html_updated_at']) && is_string($row['html_updated_at']) && trim($row['html_updated_at']) !== ''
            ? trim($row['html_updated_at'])
            : null;

        $zipDocroot = isset($row['zip_docroot']) && is_string($row['zip_docroot'])
            ? trim(str_replace('\\', '/', trim($row['zip_docroot'])), '/')
            : '';

        $zipSha256 = isset($row['zip_sha256']) && is_string($row['zip_sha256']) && trim($row['zip_sha256']) !== ''
            ? trim($row['zip_sha256'])
            : null;

        $zipUpdatedAt = isset($row['zip_updated_at']) && is_string($row['zip_updated_at']) && trim($row['zip_updated_at']) !== ''
            ? trim($row['zip_updated_at'])
            : null;

        $zipSourceType = strtolower(trim((string) ($row['zip_source_type'] ?? self::ZIP_SOURCE_UPLOAD)));
        if (!in_array($zipSourceType, self::ALLOWED_ZIP_SOURCE_TYPES, true)) {
            $zipSourceType = self::ZIP_SOURCE_UPLOAD;
        }

        $zipSourceUrl = isset($row['zip_source_url']) && is_string($row['zip_source_url']) && trim($row['zip_source_url']) !== ''
            ? trim($row['zip_source_url'])
            : null;

        $pluginSlug = isset($row['plugin_slug']) && is_string($row['plugin_slug']) && trim($row['plugin_slug']) !== ''
            ? strtolower(trim($row['plugin_slug']))
            : null;

        $pluginVersion = isset($row['plugin_version']) && is_string($row['plugin_version']) && trim($row['plugin_version']) !== ''
            ? trim($row['plugin_version'])
            : null;

        $pluginPreviousVersion = isset($row['plugin_previous_version']) && is_string($row['plugin_previous_version']) && trim($row['plugin_previous_version']) !== ''
            ? trim($row['plugin_previous_version'])
            : null;

        $pluginMountPrefix = array_key_exists('plugin_mount_prefix', $row) && is_string($row['plugin_mount_prefix'])
            ? trim($row['plugin_mount_prefix'])
            : '/api';

        $pluginIsolatedStorage = strtolower(trim((string) ($row['plugin_isolated_storage'] ?? 'per_domain')));
        if ($pluginIsolatedStorage !== 'shared' && $pluginIsolatedStorage !== 'per_domain') {
            $pluginIsolatedStorage = 'per_domain';
        }

        return new self(
            host: strtolower(trim((string) ($row['host'] ?? ''))),
            enabled: (int) ($row['enabled'] ?? 1) === 1,
            mode: $mode,
            aliases: array_values(array_unique($aliases)),
            canonicalRedirect: (int) ($row['canonical_redirect'] ?? 1) === 1,
            cachePublic: (int) ($row['cache_public'] ?? 1) === 1,
            cacheTtlSec: max(0, (int) ($row['cache_ttl_sec'] ?? 3600)),
            seoAllowBots: (int) ($row['seo_allow_bots'] ?? 0) === 1,
            htmlSha256: $htmlSha256,
            htmlSizeBytes: max(0, (int) ($row['html_size_bytes'] ?? 0)),
            htmlUpdatedAt: $htmlUpdatedAt,
            proxyTargetUrl: $proxyTarget,
            proxyPathMode: $pathMode,
            proxyRewriteRedirects: (int) ($row['proxy_rewrite_redirects'] ?? 1) === 1,
            proxyTimeoutSec: max(1, min(25, (int) ($row['proxy_timeout_sec'] ?? 12))),
            proxyMaxBytes: max(1024, min(10 * 1024 * 1024, (int) ($row['proxy_max_bytes'] ?? (5 * 1024 * 1024)))),
            notes: (string) ($row['notes'] ?? ''),
            createdAt: (string) ($row['created_at'] ?? gmdate('c')),
            updatedAt: (string) ($row['updated_at'] ?? gmdate('c')),
            zipDocroot: $zipDocroot,
            zipSha256: $zipSha256,
            zipSizeBytes: max(0, (int) ($row['zip_size_bytes'] ?? 0)),
            zipFileCount: max(0, (int) ($row['zip_file_count'] ?? 0)),
            zipUpdatedAt: $zipUpdatedAt,
            zipSpaFallback: (int) ($row['zip_spa_fallback'] ?? 0) === 1,
            zipSourceType: $zipSourceType,
            zipSourceUrl: $zipSourceUrl,
            pluginSlug: $pluginSlug,
            pluginVersion: $pluginVersion,
            pluginPreviousVersion: $pluginPreviousVersion,
            pluginMountPrefix: $pluginMountPrefix,
            pluginDynamicFallback: (int) ($row['plugin_dynamic_fallback'] ?? 0) === 1,
            pluginCacheHtml: (int) ($row['plugin_cache_html'] ?? 0) === 1,
            pluginIsolatedStorage: $pluginIsolatedStorage,
            pluginSafeModeStaticFallback: (int) ($row['plugin_safe_mode_static_fallback'] ?? 0) === 1
        );
    }

    /**
     * Converts this record into a public JSON-serializable associative array.
     *
     * @return array<string, mixed>
     */
    public function toArray(): array
    {
        return [
            'host' => $this->host,
            'enabled' => $this->enabled,
            'mode' => $this->mode,
            'aliases' => $this->aliases,
            'canonical_redirect' => $this->canonicalRedirect,
            'cache_public' => $this->cachePublic,
            'cache_ttl_sec' => $this->cacheTtlSec,
            'seo_allow_bots' => $this->seoAllowBots,
            'html_sha256' => $this->htmlSha256,
            'html_size_bytes' => $this->htmlSizeBytes,
            'html_updated_at' => $this->htmlUpdatedAt,
            'proxy_target_url' => $this->proxyTargetUrl,
            'proxy_path_mode' => $this->proxyPathMode,
            'proxy_rewrite_redirects' => $this->proxyRewriteRedirects,
            'proxy_timeout_sec' => $this->proxyTimeoutSec,
            'proxy_max_bytes' => $this->proxyMaxBytes,
            'zip_docroot' => $this->zipDocroot,
            'zip_sha256' => $this->zipSha256,
            'zip_size_bytes' => $this->zipSizeBytes,
            'zip_file_count' => $this->zipFileCount,
            'zip_updated_at' => $this->zipUpdatedAt,
            'zip_spa_fallback' => $this->zipSpaFallback,
            'zip_source_type' => $this->zipSourceType,
            'zip_source_url' => $this->zipSourceUrl,
            'plugin_slug' => $this->pluginSlug,
            'plugin_version' => $this->pluginVersion,
            'plugin_previous_version' => $this->pluginPreviousVersion,
            'plugin_mount_prefix' => $this->pluginMountPrefix,
            'plugin_dynamic_fallback' => $this->pluginDynamicFallback,
            'plugin_cache_html' => $this->pluginCacheHtml,
            'plugin_isolated_storage' => $this->pluginIsolatedStorage,
            'plugin_safe_mode_static_fallback' => $this->pluginSafeModeStaticFallback,
            'notes' => $this->notes,
            'created_at' => $this->createdAt,
            'updated_at' => $this->updatedAt,
        ];
    }

    /**
     * Converts this record into a DomainRegistry compilation entry.
     *
     * @return array<string, mixed>
     */
    public function toRegistryEntry(?string $htmlFilePath, ?string $zipFilePath = null, ?string $pluginSiteZipPath = null): array
    {
        $isZipLike = $this->mode === self::MODE_ZIP_SITE || $this->mode === self::MODE_PLUGIN_SITE;
        $resolvedZipFile = $this->mode === self::MODE_PLUGIN_SITE
            ? $pluginSiteZipPath
            : ($this->mode === self::MODE_ZIP_SITE ? $zipFilePath : null);

        return [
            'app' => $this->mode,
            'mode' => $this->mode,
            'enabled' => $this->enabled,
            'aliases' => $this->aliases,
            'canonical_redirect' => $this->canonicalRedirect,
            'cache_public' => $this->cachePublic,
            'cache_ttl_sec' => $this->cacheTtlSec,
            'seo_allow_bots' => $this->seoAllowBots,
            'html_file' => $this->mode === self::MODE_SINGLE_HTML ? $htmlFilePath : null,
            'html_sha256' => $this->mode === self::MODE_SINGLE_HTML ? $this->htmlSha256 : null,
            'proxy_target_url' => $this->mode === self::MODE_PROXY ? $this->proxyTargetUrl : null,
            'proxy_path_mode' => $this->proxyPathMode,
            'proxy_rewrite_redirects' => $this->proxyRewriteRedirects,
            'proxy_timeout_sec' => $this->proxyTimeoutSec,
            'proxy_max_bytes' => $this->proxyMaxBytes,
            'zip_file' => $resolvedZipFile,
            'zip_docroot' => $isZipLike ? $this->zipDocroot : '',
            'zip_sha256' => $isZipLike ? $this->zipSha256 : null,
            'zip_spa_fallback' => $isZipLike ? $this->zipSpaFallback : false,
            'plugin_slug' => $this->mode === self::MODE_PLUGIN_SITE ? $this->pluginSlug : null,
            'plugin_version' => $this->mode === self::MODE_PLUGIN_SITE ? $this->pluginVersion : null,
            'plugin_previous_version' => $this->mode === self::MODE_PLUGIN_SITE ? $this->pluginPreviousVersion : null,
            'plugin_mount_prefix' => $this->mode === self::MODE_PLUGIN_SITE ? $this->pluginMountPrefix : '/api',
            'plugin_dynamic_fallback' => $this->mode === self::MODE_PLUGIN_SITE ? $this->pluginDynamicFallback : false,
            'plugin_cache_html' => $this->mode === self::MODE_PLUGIN_SITE ? $this->pluginCacheHtml : false,
            'plugin_isolated_storage' => $this->mode === self::MODE_PLUGIN_SITE ? $this->pluginIsolatedStorage : 'per_domain',
            'plugin_safe_mode_static_fallback' => $this->mode === self::MODE_PLUGIN_SITE ? $this->pluginSafeModeStaticFallback : false,
            'public_root' => null,
            'workspace_member_id' => null,
            'source' => 'dynamic',
        ];
    }
}
