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
    public function buildRobotsTxt(
        ?array $domainConfig = null,
        ?string $requestHost = null,
        ?Plugins\PluginRuntime $pluginRuntime = null
    ): string {
        if (!$this->isEnabledForDomain($domainConfig)) {
            $base = "User-agent: *\nDisallow: /\n";
        } else {
            $host = $this->resolvePublicHost($domainConfig, $requestHost);
            $base = "User-agent: *\nAllow: /\nDisallow: /api\nDisallow: /api/\nDisallow: /mcp\n\nSitemap: https://{$host}/sitemap.xml\n";
        }

        if ($pluginRuntime !== null) {
            $host = $this->resolvePublicHost($domainConfig, $requestHost);
            return $pluginRuntime->runSeoRobotsTxt($base, [
                'host' => $host,
                'domain' => $domainConfig,
                'allow_bots' => $this->isEnabledForDomain($domainConfig),
            ]);
        }

        return $base;
    }

    /**
     * Builds sitemap.xml body deterministically for a domain and host.
     * Dispatches `seo.sitemap_urls` plugin hooks when a PluginRuntime is supplied.
     *
     * @param array<string, mixed>|null $domainConfig
     */
    public function buildSitemapXml(
        ?array $domainConfig = null,
        ?string $requestHost = null,
        ?Plugins\PluginRuntime $pluginRuntime = null
    ): string {
        if (!$this->isEnabledForDomain($domainConfig)) {
            return "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n"
                . "<urlset xmlns=\"http://www.sitemaps.org/schemas/sitemap/0.9\"></urlset>\n";
        }

        $rawHost = $this->resolvePublicHost($domainConfig, $requestHost);
        $entries = [
            [
                'loc' => 'https://' . $rawHost . '/',
                'changefreq' => 'weekly',
                'priority' => '1.0',
            ],
        ];

        if ($pluginRuntime !== null) {
            $entries = $pluginRuntime->runSeoSitemapUrls($entries, [
                'host' => $rawHost,
                'domain' => $domainConfig,
            ]);
        }

        $hasAlternates = false;
        foreach ($entries as $entry) {
            if (is_array($entry) && !empty($entry['alternates']) && is_array($entry['alternates'])) {
                $hasAlternates = true;
                break;
            }
        }

        $xml = "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n";
        $xml .= $hasAlternates
            ? "<urlset xmlns=\"http://www.sitemaps.org/schemas/sitemap/0.9\" xmlns:xhtml=\"http://www.w3.org/1999/xhtml\">\n"
            : "<urlset xmlns=\"http://www.sitemaps.org/schemas/sitemap/0.9\">\n";

        $seenLocs = [];
        foreach ($entries as $entry) {
            if (!is_array($entry)) {
                continue;
            }
            $loc = trim((string) ($entry['loc'] ?? ''));
            if ($loc === '') {
                continue;
            }
            if (str_starts_with($loc, '/')) {
                $loc = 'https://' . $rawHost . $loc;
            }
            if (!preg_match('/^https?:\/\//i', $loc) || isset($seenLocs[$loc])) {
                continue;
            }
            $seenLocs[$loc] = true;

            $xml .= "  <url>\n";
            $xml .= '    <loc>' . htmlspecialchars($loc, ENT_XML1 | ENT_QUOTES, 'UTF-8') . "</loc>\n";
            if (!empty($entry['lastmod'])) {
                $xml .= '    <lastmod>' . htmlspecialchars(trim((string) $entry['lastmod']), ENT_XML1 | ENT_QUOTES, 'UTF-8') . "</lastmod>\n";
            }
            if (!empty($entry['changefreq'])) {
                $xml .= '    <changefreq>' . htmlspecialchars(trim((string) $entry['changefreq']), ENT_XML1 | ENT_QUOTES, 'UTF-8') . "</changefreq>\n";
            }
            if (isset($entry['priority']) && $entry['priority'] !== '') {
                $xml .= '    <priority>' . htmlspecialchars(trim((string) $entry['priority']), ENT_XML1 | ENT_QUOTES, 'UTF-8') . "</priority>\n";
            }
            if (!empty($entry['alternates']) && is_array($entry['alternates'])) {
                foreach ($entry['alternates'] as $alt) {
                    if (!is_array($alt) || empty($alt['hreflang']) || empty($alt['href'])) {
                        continue;
                    }
                    $hl = htmlspecialchars(trim((string) $alt['hreflang']), ENT_XML1 | ENT_QUOTES, 'UTF-8');
                    $hr = htmlspecialchars(trim((string) $alt['href']), ENT_XML1 | ENT_QUOTES, 'UTF-8');
                    $xml .= "    <xhtml:link rel=\"alternate\" hreflang=\"{$hl}\" href=\"{$hr}\" />\n";
                }
            }
            $xml .= "  </url>\n";
        }

        $xml .= "</urlset>\n";
        return $xml;
    }

    /**
     * @param array<string, mixed>|null $domainConfig
     */
    public function sendRobotsTxt(
        ?array $domainConfig = null,
        ?string $requestHost = null,
        ?Plugins\PluginRuntime $pluginRuntime = null
    ): never {
        header('Content-Type: text/plain; charset=utf-8');
        header('X-Content-Type-Options: nosniff');
        header('Cache-Control: no-cache, must-revalidate');

        if (!$this->isEnabledForDomain($domainConfig)) {
            header('X-Robots-Tag: noindex, nofollow, noarchive');
        }

        echo $this->buildRobotsTxt($domainConfig, $requestHost, $pluginRuntime);
        exit;
    }

    /**
     * @param array<string, mixed>|null $domainConfig
     */
    public function sendSitemapXml(
        ?array $domainConfig = null,
        ?string $requestHost = null,
        ?Plugins\PluginRuntime $pluginRuntime = null
    ): never {
        header('Content-Type: application/xml; charset=utf-8');
        header('X-Content-Type-Options: nosniff');
        header('Cache-Control: no-cache, must-revalidate');

        if (!$this->isEnabledForDomain($domainConfig)) {
            header('X-Robots-Tag: noindex, nofollow, noarchive');
        }

        echo $this->buildSitemapXml($domainConfig, $requestHost, $pluginRuntime);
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
