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

    public const PATH_MODE_PASSTHROUGH = 'passthrough';
    public const PATH_MODE_ROOT_ONLY = 'root_only';

    /** @var string[] */
    public const ALLOWED_MODES = [
        self::MODE_SINGLE_HTML,
        self::MODE_PROXY,
    ];

    /** @var string[] */
    public const ALLOWED_PROXY_PATH_MODES = [
        self::PATH_MODE_PASSTHROUGH,
        self::PATH_MODE_ROOT_ONLY,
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
        public readonly string $updatedAt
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
            updatedAt: (string) ($row['updated_at'] ?? gmdate('c'))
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
    public function toRegistryEntry(?string $htmlFilePath): array
    {
        return [
            'app' => $this->mode === self::MODE_PROXY ? 'proxy' : 'single_html',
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
            'public_root' => null,
            'workspace_member_id' => null,
            'source' => 'dynamic',
        ];
    }
}
