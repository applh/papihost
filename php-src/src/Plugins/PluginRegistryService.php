<?php
declare(strict_types=1);

namespace PapiHost\Plugins;

use PapiHost\Domains\ProxySecurityGuard;

/**
 * Fetches, validates, caches, and diffs static JSON plugin registry feeds (`registry.json`).
 *
 * Uses SSRF-hardened IP-pinned HTTPS cURL downloads with manual redirect checks and a
 * 1 MB response cap. Cross-references registry entries against locally installed plugins
 * in PluginStore to surface available SemVer updates.
 */
final class PluginRegistryService
{
    private const MAX_REGISTRY_BYTES = 1048576; // 1 MB
    private const CACHE_TTL_SEC = 300;          // 5 minutes

    /** @var string[] */
    private readonly array $configuredRegistries;
    /** @var string[] */
    private readonly array $allowedHosts;
    private readonly string $cacheDir;
    private readonly PluginStore $store;

    /**
     * @param array<string, mixed> $config
     */
    public function __construct(array $config, PluginStore $store)
    {
        $pluginCfg = is_array($config['plugins'] ?? null) ? $config['plugins'] : [];
        $baseStorage = rtrim((string) ($pluginCfg['storage_dir'] ?? (dirname(__DIR__, 2) . '/storage/plugins')), '/\\');
        $this->cacheDir = $baseStorage . '/_registry_cache';
        $this->store = $store;

        $rawFeeds = is_array($pluginCfg['registries'] ?? null) ? $pluginCfg['registries'] : [];
        $this->configuredRegistries = array_values(array_filter(array_map(
            static fn($u): string => trim((string) $u),
            $rawFeeds
        ), static fn(string $u): bool => $u !== ''));

        $rawAllowed = is_array($pluginCfg['allowed_registry_hosts'] ?? null)
            ? $pluginCfg['allowed_registry_hosts']
            : (is_array($pluginCfg['allowed_zip_hosts'] ?? null) ? $pluginCfg['allowed_zip_hosts'] : []);
        $this->allowedHosts = array_values(array_filter(array_map(
            static fn($h): string => strtolower(trim((string) $h)),
            $rawAllowed
        ), static fn(string $h): bool => $h !== ''));
    }

    /**
     * @return string[]
     */
    public function getConfiguredRegistries(): array
    {
        return $this->configuredRegistries;
    }

    /**
     * Validates a decoded `registry.json` structure (Schema `papihost.plugin_registry/v1`).
     *
     * @return array{ok: bool, errors: string[], registry: ?array<string, mixed>}
     */
    public static function validateRegistryPayload(mixed $raw): array
    {
        if (!is_array($raw)) {
            return ['ok' => false, 'errors' => ['Registry payload must be a JSON object.'], 'registry' => null];
        }

        $errors = [];
        $schema = trim((string) ($raw['schema_version'] ?? ''));
        if ($schema !== '1.0') {
            $errors[] = 'registry.json schema_version must be "1.0".';
        }

        $name = trim((string) ($raw['name'] ?? ''));
        if ($name === '') {
            $errors[] = 'registry.json requires a non-empty name.';
        }

        $pluginsRaw = $raw['plugins'] ?? null;
        if (!is_array($pluginsRaw)) {
            $errors[] = 'registry.json requires a plugins array.';
            return ['ok' => false, 'errors' => $errors, 'registry' => null];
        }

        $normalizedPlugins = [];
        foreach ($pluginsRaw as $idx => $entry) {
            if (!is_array($entry)) {
                $errors[] = sprintf('plugins[%d] must be an object.', $idx);
                continue;
            }
            $slug = strtolower(trim((string) ($entry['slug'] ?? '')));
            $version = trim((string) ($entry['version'] ?? ''));
            $pName = trim((string) ($entry['name'] ?? $slug));
            $zipUrl = trim((string) ($entry['zip_url'] ?? ''));
            $gitUrl = trim((string) ($entry['git_url'] ?? ''));

            if (preg_match(PluginManifestValidator::SLUG_REGEX, $slug) !== 1) {
                $errors[] = sprintf('plugins[%d].slug "%s" is invalid.', $idx, $slug);
                continue;
            }
            if (preg_match(PluginManifestValidator::SEMVER_REGEX, $version) !== 1) {
                $errors[] = sprintf('plugins[%d].version "%s" must be valid SemVer.', $idx, $version);
                continue;
            }
            if ($zipUrl === '' && $gitUrl === '') {
                $errors[] = sprintf('plugins[%d] ("%s") must specify zip_url or git_url.', $idx, $slug);
                continue;
            }
            if ($zipUrl !== '' && !str_starts_with(strtolower($zipUrl), 'https://')) {
                $errors[] = sprintf('plugins[%d].zip_url must use https://.', $idx);
                continue;
            }
            if ($gitUrl !== '' && !str_starts_with(strtolower($gitUrl), 'https://')) {
                $errors[] = sprintf('plugins[%d].git_url must use https://.', $idx);
                continue;
            }

            $normalizedPlugins[] = [
                'slug' => $slug,
                'name' => $pName,
                'version' => $version,
                'description' => trim((string) ($entry['description'] ?? '')),
                'category' => trim((string) ($entry['category'] ?? 'general')),
                'author' => trim((string) ($entry['author'] ?? 'Unknown')),
                'license' => trim((string) ($entry['license'] ?? '')),
                'min_php' => trim((string) ($entry['min_php'] ?? '8.1')),
                'homepage' => trim((string) ($entry['homepage'] ?? '')),
                'zip_url' => $zipUrl,
                'git_url' => $gitUrl,
                'ref' => trim((string) ($entry['ref'] ?? '')),
                'subpath' => trim((string) ($entry['subpath'] ?? '')),
                'sha256' => strtolower(trim((string) ($entry['sha256'] ?? ''))),
                'signature' => trim((string) ($entry['signature'] ?? '')),
                'signature_key_id' => trim((string) ($entry['signature_key_id'] ?? '')),
                'capabilities' => is_array($entry['capabilities'] ?? null) ? array_values(array_map('strval', $entry['capabilities'])) : [],
                'changelog' => trim((string) ($entry['changelog'] ?? '')),
                'released_at' => trim((string) ($entry['released_at'] ?? '')),
            ];
        }

        if ($errors !== []) {
            return ['ok' => false, 'errors' => $errors, 'registry' => null];
        }

        return [
            'ok' => true,
            'errors' => [],
            'registry' => [
                'schema_version' => '1.0',
                'name' => $name,
                'description' => trim((string) ($raw['description'] ?? '')),
                'updated_at' => trim((string) ($raw['updated_at'] ?? '')),
                'plugins' => $normalizedPlugins,
            ],
        ];
    }

    /**
     * Lists plugins from configured registry feeds (or an explicit registry_url),
     * annotated with local installation & SemVer update availability status.
     *
     * @param array<string, mixed> $options
     * @return array<string, mixed>
     */
    public function listCatalog(array $options = []): array
    {
        $explicitUrl = trim((string) ($options['registry_url'] ?? ''));
        $search = strtolower(trim((string) ($options['search'] ?? '')));
        $category = strtolower(trim((string) ($options['category'] ?? '')));
        $bypassCache = !empty($options['refresh']);

        $feeds = $explicitUrl !== '' ? [$explicitUrl] : $this->configuredRegistries;
        if ($feeds === []) {
            return [
                'ok' => true,
                'feeds' => [],
                'count' => 0,
                'plugins' => [],
                'errors' => [],
                'message' => 'No plugin registries configured in plugins.registries. Pass registry_url or configure plugins.registries in config.php.',
            ];
        }

        $installedBySlug = [];
        foreach ($this->store->listPlugins('all') as $installed) {
            $installedBySlug[(string) $installed['slug']] = $installed;
        }

        $entriesBySlug = [];
        $feedSummaries = [];
        $errors = [];

        foreach ($feeds as $feedUrl) {
            try {
                $reg = $this->fetchAndValidateFeed($feedUrl, $bypassCache);
                $feedSummaries[] = [
                    'url' => $feedUrl,
                    'name' => $reg['name'],
                    'updated_at' => $reg['updated_at'],
                    'plugin_count' => count($reg['plugins']),
                ];
                foreach ($reg['plugins'] as $item) {
                    $slug = (string) $item['slug'];
                    if (
                        isset($entriesBySlug[$slug])
                        && version_compare((string) $entriesBySlug[$slug]['version'], (string) $item['version'], '>=')
                    ) {
                        continue;
                    }
                    $installed = $installedBySlug[$slug] ?? null;
                    $installedVersion = $installed !== null ? (string) $installed['active_version'] : null;
                    $updateAvailable = $installedVersion !== null
                        && version_compare((string) $item['version'], $installedVersion, '>');

                    $entriesBySlug[$slug] = array_merge($item, [
                        'registry_url' => $feedUrl,
                        'registry_name' => $reg['name'],
                        'installed' => $installed !== null,
                        'installed_version' => $installedVersion,
                        'installed_enabled' => $installed !== null ? (bool) $installed['enabled'] : false,
                        'update_available' => $updateAvailable,
                        'signed' => ((string) ($item['signature'] ?? '')) !== '',
                    ]);
                }
            } catch (\Throwable $e) {
                $errors[] = ['url' => $feedUrl, 'error' => $e->getMessage()];
            }
        }

        $filtered = array_values(array_filter($entriesBySlug, static function (array $p) use ($search, $category): bool {
            if ($category !== '' && $category !== 'all' && strtolower((string) $p['category']) !== $category) {
                return false;
            }
            if ($search !== '') {
                $hay = strtolower($p['slug'] . ' ' . $p['name'] . ' ' . $p['description'] . ' ' . $p['author']);
                if (!str_contains($hay, $search)) {
                    return false;
                }
            }
            return true;
        }));

        usort($filtered, static fn(array $a, array $b): int => strcmp((string) $a['slug'], (string) $b['slug']));

        return [
            'ok' => true,
            'feeds' => $feedSummaries,
            'count' => count($filtered),
            'plugins' => $filtered,
            'errors' => $errors,
        ];
    }

    /**
     * Checks installed plugins against configured (or supplied) registry feeds for SemVer updates.
     *
     * @param array<string, mixed> $options
     * @return array<string, mixed>
     */
    public function checkUpdates(array $options = []): array
    {
        $catalog = $this->listCatalog(array_merge($options, ['refresh' => true]));
        $updates = array_values(array_filter(
            $catalog['plugins'],
            static fn(array $p): bool => !empty($p['update_available'])
        ));

        return [
            'ok' => true,
            'checked_feeds' => count($catalog['feeds']),
            'updates_available' => count($updates),
            'updates' => $updates,
            'errors' => $catalog['errors'],
        ];
    }

    /**
     * @return array<string, mixed>
     */
    private function fetchAndValidateFeed(string $feedUrl, bool $bypassCache): array
    {
        $validated = ProxySecurityGuard::validateTargetUrlSyntax($feedUrl);
        if ($validated['scheme'] !== 'https') {
            throw new \InvalidArgumentException('Registry feed URLs must use https://.');
        }

        $cacheFile = $this->cacheDir . '/' . hash('sha256', $feedUrl) . '.json';
        if (!$bypassCache && is_file($cacheFile)) {
            $age = time() - (int) (@filemtime($cacheFile) ?: 0);
            if ($age >= 0 && $age < self::CACHE_TTL_SEC) {
                $cached = json_decode((string) @file_get_contents($cacheFile), true);
                if (is_array($cached)) {
                    return $cached;
                }
            }
        }

        $rawBody = $this->downloadRegistryJson($feedUrl);
        $decoded = json_decode($rawBody, true);
        if (json_last_error() !== JSON_ERROR_NONE) {
            throw new \RuntimeException('Registry feed returned invalid JSON: ' . json_last_error_msg());
        }

        $result = self::validateRegistryPayload($decoded);
        if (!$result['ok'] || !is_array($result['registry'])) {
            throw new \RuntimeException('Registry validation failed: ' . implode(' ', $result['errors']));
        }

        if (!is_dir($this->cacheDir)) {
            @mkdir($this->cacheDir, 0750, true);
        }
        if (is_dir($this->cacheDir)) {
            @file_put_contents($cacheFile, json_encode($result['registry'], JSON_UNESCAPED_SLASHES), LOCK_EX);
            @chmod($cacheFile, 0640);
        }

        return $result['registry'];
    }

    private function downloadRegistryJson(string $url): string
    {
        if (!function_exists('curl_init')) {
            throw new \RuntimeException('PHP cURL extension is required to fetch remote plugin registries.');
        }

        $currentUrl = $url;
        $maxRedirects = 3;

        for ($hop = 0; $hop <= $maxRedirects; $hop++) {
            $validated = ProxySecurityGuard::validateTargetUrlSyntax($currentUrl);
            if ($validated['scheme'] !== 'https') {
                throw new \RuntimeException('Registry redirect to non-HTTPS URL blocked.');
            }
            $host = strtolower($validated['host']);
            if ($this->allowedHosts !== [] && !in_array($host, $this->allowedHosts, true)) {
                throw new \RuntimeException(sprintf("Registry host '%s' is not in allowed registry/ZIP hosts.", $host));
            }

            $ips = ProxySecurityGuard::resolveAndValidatePublicIps($host);
            $resolveEntry = sprintf('%s:%d:%s', $host, $validated['port'], $ips[0]);

            $body = '';
            $overflow = false;
            $locationHeader = '';

            $ch = curl_init($currentUrl);
            if ($ch === false) {
                throw new \RuntimeException('Failed to initialize cURL for registry fetch.');
            }

            curl_setopt_array($ch, [
                CURLOPT_RETURNTRANSFER => false,
                CURLOPT_FOLLOWLOCATION => false,
                CURLOPT_CONNECTTIMEOUT => 6,
                CURLOPT_TIMEOUT => 12,
                CURLOPT_SSL_VERIFYPEER => true,
                CURLOPT_SSL_VERIFYHOST => 2,
                CURLOPT_RESOLVE => [$resolveEntry],
                CURLOPT_USERAGENT => 'PapiHost-PluginRegistry/1.0',
                CURLOPT_HTTPHEADER => ['Accept: application/json'],
                CURLOPT_HEADERFUNCTION => static function ($curl, string $headerLine) use (&$locationHeader): int {
                    if (stripos($headerLine, 'Location:') === 0) {
                        $locationHeader = trim(substr($headerLine, 9));
                    }
                    return strlen($headerLine);
                },
                CURLOPT_WRITEFUNCTION => static function ($curl, string $chunk) use (&$body, &$overflow): int {
                    $len = strlen($chunk);
                    if (strlen($body) + $len > self::MAX_REGISTRY_BYTES) {
                        $overflow = true;
                        return 0;
                    }
                    $body .= $chunk;
                    return $len;
                },
            ]);

            $ok = curl_exec($ch);
            $httpCode = (int) curl_getinfo($ch, CURLINFO_HTTP_CODE);
            $curlErr = curl_error($ch);
            curl_close($ch);

            if ($overflow) {
                throw new \RuntimeException('Registry JSON feed exceeds 1 MB safety limit.');
            }
            if ($ok === false && $httpCode === 0) {
                throw new \RuntimeException('Network error fetching registry feed: ' . $curlErr);
            }
            if (in_array($httpCode, [301, 302, 303, 307, 308], true) && $locationHeader !== '') {
                $currentUrl = str_starts_with($locationHeader, '/')
                    ? ('https://' . $host . $locationHeader)
                    : $locationHeader;
                continue;
            }
            if ($httpCode < 200 || $httpCode >= 300) {
                throw new \RuntimeException(sprintf('Registry server returned HTTP %d.', $httpCode));
            }
            return $body;
        }

        throw new \RuntimeException('Too many redirects while fetching plugin registry.');
    }
}
