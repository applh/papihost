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

    public function sendRobotsTxt(): never
    {
        header('Content-Type: text/plain; charset=utf-8');
        header('X-Content-Type-Options: nosniff');
        header('Cache-Control: no-cache, must-revalidate');

        if (!$this->isEnabled()) {
            header('X-Robots-Tag: noindex, nofollow, noarchive');
            echo "User-agent: *\nDisallow: /\n";
            exit;
        }

        echo "User-agent: *\nAllow: /\nDisallow: /api.php\nDisallow: /api/\nDisallow: /mcp\n\nSitemap: https://applh.com/sitemap.xml\n";
        exit;
    }

    public function sendSitemapXml(): never
    {
        header('Content-Type: application/xml; charset=utf-8');
        header('X-Content-Type-Options: nosniff');
        header('Cache-Control: no-cache, must-revalidate');

        if (!$this->isEnabled()) {
            header('X-Robots-Tag: noindex, nofollow, noarchive');
            echo "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n";
            echo "<urlset xmlns=\"http://www.sitemaps.org/schemas/sitemap/0.9\"></urlset>\n";
            exit;
        }

        echo "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n";
        echo "<urlset xmlns=\"http://www.sitemaps.org/schemas/sitemap/0.9\">\n";
        echo "  <url>\n";
        echo "    <loc>https://applh.com/</loc>\n";
        echo "    <changefreq>weekly</changefreq>\n";
        echo "    <priority>1.0</priority>\n";
        echo "  </url>\n";
        echo "</urlset>\n";
        exit;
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
