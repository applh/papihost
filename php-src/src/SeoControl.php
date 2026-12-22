<?php
declare(strict_types=1);

namespace PapiHost;

/**
 * Controls search engine bot referencing (robots meta, X-Robots-Tag, robots.txt, sitemap.xml).
 *
 * By default, when SEO_INDEXING_ENABLED is unset or 0, SEO referencing is DEACTIVATED.
 * Set SEO_INDEXING_ENABLED=1 (or config.php 'seo' => ['allow_bots' => true]) to activate.
 */
final class SeoControl
{
    /** @var string[] */
    private const ENV_KEYS = [
        'SEO_INDEXING_ENABLED',
        'SEO_BOT_INDEXING',
        'ALLOW_SEARCH_BOTS',
    ];

    /** @var array<string, mixed> */
    private array $config;

    /**
     * @param array<string, mixed>|null $config
     */
    public function __construct(?array $config = null)
    {
        if (is_array($config)) {
            $this->config = $config;
            return;
        }

        try {
            $this->config = isConfigured() ? loadConfig() : [];
        } catch (\Throwable) {
            $this->config = [];
        }
    }

    /**
     * Returns true ONLY when explicitly activated via env var (1/true) or config.php fallback.
     * Defaults strictly to false when unset or 0.
     */
    public function isEnabled(): bool
    {
        foreach (self::ENV_KEYS as $key) {
            $raw = getenv($key);
            if (is_string($raw) && trim($raw) !== '') {
                return $this->parseFlag($raw);
            }
        }

        $seoCfg = is_array($this->config['seo'] ?? null) ? $this->config['seo'] : [];
        if (array_key_exists('allow_bots', $seoCfg)) {
            return $this->parseMixedFlag($seoCfg['allow_bots']);
        }
        if (array_key_exists('seo_indexing', $this->config)) {
            return $this->parseMixedFlag($this->config['seo_indexing']);
        }

        return false;
    }

    public function robotsMetaContent(): string
    {
        return $this->isEnabled()
            ? 'index, follow'
            : 'noindex, nofollow, noarchive, nosnippet, noimageindex';
    }

    public function applyHttpHeaders(): void
    {
        if (!$this->isEnabled()) {
            header('X-Robots-Tag: noindex, nofollow, noarchive, nosnippet, noimageindex');
        }
    }

    /**
     * Evaluates bot indexing permission for a specific domain config (falling back to global flag).
     *
     * @param array<string, mixed>|null $domainConfig
     */
    public function isEnabledForDomain(?array $domainConfig = null): bool
    {
        if (is_array($domainConfig) && array_key_exists('seo_allow_bots', $domainConfig) && $domainConfig['seo_allow_bots'] !== null) {
            return $this->parseMixedFlag($domainConfig['seo_allow_bots']);
        }
        return $this->isEnabled();
    }

    /**
     * Builds robots.txt body deterministically for a domain and host.
     *
     * @param array<string, mixed>|null $domainConfig
     */
    public function buildRobotsTxt(?array $domainConfig = null, ?string $requestHost = null): string
    {
        if (!$this->isEnabledForDomain($domainConfig)) {
            return "User-agent: *\nDisallow: /\n";
        }

        $host = $this->resolvePublicHost($domainConfig, $requestHost);
        return "User-agent: *\nAllow: /\nDisallow: /api\nDisallow: /api/\nDisallow: /mcp\n\nSitemap: https://{$host}/sitemap.xml\n";
    }

    /**
     * Builds sitemap.xml body deterministically for a domain and host.
     *
     * @param array<string, mixed>|null $domainConfig
     */
    public function buildSitemapXml(?array $domainConfig = null, ?string $requestHost = null): string
    {
        if (!$this->isEnabledForDomain($domainConfig)) {
            return "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n"
                . "<urlset xmlns=\"http://www.sitemaps.org/schemas/sitemap/0.9\"></urlset>\n";
        }

        $host = htmlspecialchars($this->resolvePublicHost($domainConfig, $requestHost), ENT_XML1 | ENT_QUOTES, 'UTF-8');
        return "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n"
            . "<urlset xmlns=\"http://www.sitemaps.org/schemas/sitemap/0.9\">\n"
            . "  <url>\n"
            . "    <loc>https://{$host}/</loc>\n"
            . "    <changefreq>weekly</changefreq>\n"
            . "    <priority>1.0</priority>\n"
            . "  </url>\n"
            . "</urlset>\n";
    }

    /**
     * @param array<string, mixed>|null $domainConfig
     */
    public function sendRobotsTxt(?array $domainConfig = null, ?string $requestHost = null): never
    {
        header('Content-Type: text/plain; charset=utf-8');
        header('X-Content-Type-Options: nosniff');
        header('Cache-Control: no-cache, must-revalidate');

        if (!$this->isEnabledForDomain($domainConfig)) {
            header('X-Robots-Tag: noindex, nofollow, noarchive');
        }

        echo $this->buildRobotsTxt($domainConfig, $requestHost);
        exit;
    }

    /**
     * @param array<string, mixed>|null $domainConfig
     */
    public function sendSitemapXml(?array $domainConfig = null, ?string $requestHost = null): never
    {
        header('Content-Type: application/xml; charset=utf-8');
        header('X-Content-Type-Options: nosniff');
        header('Cache-Control: no-cache, must-revalidate');

        if (!$this->isEnabledForDomain($domainConfig)) {
            header('X-Robots-Tag: noindex, nofollow, noarchive');
        }

        echo $this->buildSitemapXml($domainConfig, $requestHost);
        exit;
    }

    /**
     * @param array<string, mixed>|null $domainConfig
     */
    private function resolvePublicHost(?array $domainConfig, ?string $requestHost): string
    {
        if (is_array($domainConfig) && is_string($domainConfig['primary_host'] ?? null) && trim($domainConfig['primary_host']) !== '') {
            return strtolower(trim((string) $domainConfig['primary_host']));
        }
        if ($requestHost !== null && trim($requestHost) !== '') {
            return strtolower(trim($requestHost));
        }
        return 'applh.com';
    }

    private function parseFlag(string $raw): bool
    {
        $normalized = strtolower(trim($raw));
        return in_array($normalized, ['1', 'true', 'yes', 'on'], true);
    }

    private function parseMixedFlag(mixed $value): bool
    {
        if (is_bool($value)) {
            return $value;
        }
        if (is_int($value)) {
            return $value === 1;
        }
        if (is_string($value)) {
            return $this->parseFlag($value);
        }
        return false;
    }
}
