<?php
declare(strict_types=1);

namespace PapiHost\Domains;

use PapiHost\Cache\CacheConfig;
use PapiHost\Cache\CacheSecurityException;
use PapiHost\Cache\DomainRegistry;
use PapiHost\Cache\PublicPageCache;
use PapiHost\Cache\SafePath;
use PapiHost\Forms\FormManager;
use PapiHost\Forms\FormStore;
use PapiHost\Security;

/**
 * Root Admin domain lifecycle orchestrator.
 *
 * Manages SQLite-persisted multi-domain configurations, atomic Single-HTML storage
 * outside public/, OPcache DomainRegistry compilation, and automatic PublicPageCache
 * invalidation across primary hosts and aliases.
 */
final class DomainManager
{
    public const DEFAULT_MAX_HTML_BYTES = 2 * 1024 * 1024; // 2 MB
    public const DEFAULT_MAX_ALIASES = 20;

    private readonly Security $security;
    /** @var array<string, mixed> */
    private readonly array $config;
    private readonly CacheConfig $cacheConfig;
    private readonly DomainStore $store;
    private readonly DomainRegistry $registry;
    private readonly PublicPageCache $publicCache;
    private readonly DomainZipService $zipService;
    private readonly string $domainsStorageDir;
    private readonly int $maxHtmlBytes;

    /**
     * @param array<string, mixed> $config
     */
    public function __construct(
        Security $security,
        array $config,
        ?DomainStore $store = null,
        ?DomainRegistry $registry = null,
        ?PublicPageCache $publicCache = null,
        ?DomainZipService $zipService = null
    ) {
        $this->security = $security;
        $this->config = $config;
        $this->cacheConfig = CacheConfig::fromArray($config);

        $dataDir = rtrim((string) ($config['data_dir'] ?? (PAPIHOST_STORAGE_DIR . '/data')), '/\\');
        $dmCfg = is_array($config['domains_manager'] ?? null) ? $config['domains_manager'] : [];

        $sqlitePath = is_string($dmCfg['sqlite_path'] ?? null) && trim($dmCfg['sqlite_path']) !== ''
            ? trim($dmCfg['sqlite_path'])
            : ($dataDir . DIRECTORY_SEPARATOR . 'domains.sqlite');

        $this->store = $store ?? new DomainStore($sqlitePath, $this->cacheConfig->sqliteJournalMode);
        $this->registry = $registry ?? new DomainRegistry($this->cacheConfig);
        $this->publicCache = $publicCache ?? new PublicPageCache($this->cacheConfig);

        $defaultDomainsDir = defined('PAPIHOST_STORAGE_DIR')
            ? rtrim((string) PAPIHOST_STORAGE_DIR, '/\\') . DIRECTORY_SEPARATOR . 'domains'
            : dirname(__DIR__, 2) . DIRECTORY_SEPARATOR . 'storage' . DIRECTORY_SEPARATOR . 'domains';

        $configuredDir = is_string($dmCfg['storage_dir'] ?? null) && trim($dmCfg['storage_dir']) !== ''
            ? rtrim(trim($dmCfg['storage_dir']), '/\\')
            : $defaultDomainsDir;

        $this->domainsStorageDir = $configuredDir;
        $this->maxHtmlBytes = max(
            1024,
            min(10 * 1024 * 1024, (int) ($dmCfg['max_html_bytes'] ?? self::DEFAULT_MAX_HTML_BYTES))
        );
        $this->zipService = $zipService ?? new DomainZipService($this->domainsStorageDir, $dmCfg);
    }

    public function store(): DomainStore
    {
        return $this->store;
    }

    public function registry(): DomainRegistry
    {
        return $this->registry;
    }

    public function zipService(): DomainZipService
    {
        return $this->zipService;
    }

    public function domainsStorageDir(): string
    {
        return $this->domainsStorageDir;
    }

    public function maxHtmlBytes(): int
    {
        return $this->maxHtmlBytes;
    }

    /**
     * Lists managed domains with summary metadata.
     *
     * @return array<string, mixed>
     */
    public function listDomains(string $search = '', string $mode = ''): array
    {
        $records = $this->store->listAll($search, $mode);
        $items = [];
        $singleHtmlCount = 0;
        $proxyCount = 0;
        $zipSiteCount = 0;
        $enabledCount = 0;

        foreach ($records as $record) {
            if ($record->mode === DomainRecord::MODE_SINGLE_HTML) {
                $singleHtmlCount++;
            } elseif ($record->mode === DomainRecord::MODE_PROXY) {
                $proxyCount++;
            } elseif ($record->mode === DomainRecord::MODE_ZIP_SITE) {
                $zipSiteCount++;
            }
            if ($record->enabled) {
                $enabledCount++;
            }

            $arr = $record->toArray();
            $arr['html_present'] = $record->mode === DomainRecord::MODE_SINGLE_HTML
                ? $this->hasHtmlFile($record->host)
                : false;
            $arr['zip_present'] = $record->mode === DomainRecord::MODE_ZIP_SITE
                ? $this->hasZipFile($record->host)
                : false;
            $items[] = $arr;
        }

        return [
            'domains' => $items,
            'summary' => [
                'total' => count($items),
                'enabled' => $enabledCount,
                'single_html' => $singleHtmlCount,
                'proxy' => $proxyCount,
                'zip_site' => $zipSiteCount,
                'max_html_bytes' => $this->maxHtmlBytes,
                'max_zip_bytes' => $this->zipService->maxZipBytes(),
                'max_zip_uncompressed_bytes' => $this->zipService->maxUncompressedBytes(),
                'max_zip_single_file_bytes' => $this->zipService->maxSingleFileBytes(),
                'max_zip_files' => $this->zipService->maxZipFiles(),
                'allowed_zip_hosts' => $this->zipService->allowedZipHosts(),
                'management_hosts' => $this->configuredManagementHosts(),
            ],
        ];
    }

    /**
     * Fetches a single domain record and optionally includes its HTML body.
     *
     * @return array<string, mixed>
     */
    public function getDomain(string $rawHost, bool $includeHtml = false): array
    {
        $host = $this->sanitizeHostOrFail($rawHost, 'host');
        $record = $this->store->findByHost($host);
        if ($record === null) {
            throw new \InvalidArgumentException(sprintf("Domain '%s' was not found.", $host));
        }

        $result = $record->toArray();
        $result['html_present'] = $record->mode === DomainRecord::MODE_SINGLE_HTML
            ? $this->hasHtmlFile($record->host)
            : false;
        $result['zip_present'] = $record->mode === DomainRecord::MODE_ZIP_SITE
            ? $this->hasZipFile($record->host)
            : false;

        if ($includeHtml && $record->mode === DomainRecord::MODE_SINGLE_HTML) {
            $result['html'] = $this->readHtmlContent($record->host);
        }

        return ['domain' => $result];
    }

    /**
     * Creates or updates a managed domain, optionally saving Single-HTML content,
     * recompiling the OPcache DomainRegistry, and purging affected public caches.
     *
     * @param array<string, mixed> $input
     * @return array<string, mixed>
     */
    public function upsertDomain(array $input): array
    {
        $this->assertWritable();

        $host = $this->sanitizeHostOrFail((string) ($input['host'] ?? ''), 'host');
        $existing = $this->store->findByHost($host);
        $now = gmdate('c');

        $mode = strtolower(trim((string) ($input['mode'] ?? ($existing?->mode ?? DomainRecord::MODE_SINGLE_HTML))));
        if (!in_array($mode, DomainRecord::ALLOWED_MODES, true)) {
            throw new \InvalidArgumentException(
                sprintf("Invalid domain mode '%s'. Allowed modes: single_html, proxy, zip_site.", $mode)
            );
        }

        $enabled = array_key_exists('enabled', $input)
            ? (bool) $input['enabled']
            : ($existing?->enabled ?? true);

        $canonicalRedirect = array_key_exists('canonical_redirect', $input)
            ? (bool) $input['canonical_redirect']
            : ($existing?->canonicalRedirect ?? true);

        $defaultCachePublic = $mode !== DomainRecord::MODE_PROXY;
        $cachePublic = array_key_exists('cache_public', $input)
            ? (bool) $input['cache_public']
            : ($existing?->cachePublic ?? $defaultCachePublic);

        $defaultCacheTtl = $mode === DomainRecord::MODE_PROXY ? 300 : 3600;
        $cacheTtlSec = array_key_exists('cache_ttl_sec', $input)
            ? max(0, min(86400 * 30, (int) $input['cache_ttl_sec']))
            : ($existing?->cacheTtlSec ?? $defaultCacheTtl);

        $seoAllowBots = array_key_exists('seo_allow_bots', $input)
            ? (bool) $input['seo_allow_bots']
            : ($existing?->seoAllowBots ?? false);

        $aliases = $this->normalizeAliases($input['aliases'] ?? ($existing?->aliases ?? []), $host);
        $this->assertNoHostCollisions($host, $aliases);

        $proxyTargetUrl = $existing?->proxyTargetUrl;
        $proxyPathMode = $existing?->proxyPathMode ?? DomainRecord::PATH_MODE_PASSTHROUGH;
        $proxyRewriteRedirects = $existing?->proxyRewriteRedirects ?? true;
        $proxyTimeoutSec = $existing?->proxyTimeoutSec ?? 12;
        $proxyMaxBytes = $existing?->proxyMaxBytes ?? (5 * 1024 * 1024);

        if ($mode === DomainRecord::MODE_PROXY) {
            $rawTarget = array_key_exists('proxy_target_url', $input)
                ? trim((string) $input['proxy_target_url'])
                : (string) ($proxyTargetUrl ?? '');

            $validatedUrl = ProxySecurityGuard::validateTargetUrlSyntax($rawTarget, array_merge([$host], $aliases));
            $proxyTargetUrl = $validatedUrl['normalized_url'];

            if (array_key_exists('proxy_path_mode', $input)) {
                $candidatePathMode = strtolower(trim((string) $input['proxy_path_mode']));
                if (!in_array($candidatePathMode, DomainRecord::ALLOWED_PROXY_PATH_MODES, true)) {
                    throw new \InvalidArgumentException('proxy_path_mode must be "passthrough" or "root_only".');
                }
                $proxyPathMode = $candidatePathMode;
            }

            if (array_key_exists('proxy_rewrite_redirects', $input)) {
                $proxyRewriteRedirects = (bool) $input['proxy_rewrite_redirects'];
            }
            if (array_key_exists('proxy_timeout_sec', $input)) {
                $proxyTimeoutSec = max(1, min(25, (int) $input['proxy_timeout_sec']));
            }
            if (array_key_exists('proxy_max_bytes', $input)) {
                $proxyMaxBytes = max(1024, min(10 * 1024 * 1024, (int) $input['proxy_max_bytes']));
            }
        } elseif (array_key_exists('proxy_target_url', $input) && trim((string) $input['proxy_target_url']) === '') {
            $proxyTargetUrl = null;
        }

        $notes = array_key_exists('notes', $input)
            ? mb_substr(trim((string) $input['notes']), 0, 500)
            : ($existing?->notes ?? '');

        $htmlSha256 = $existing?->htmlSha256;
        $htmlSizeBytes = $existing?->htmlSizeBytes ?? 0;
        $htmlUpdatedAt = $existing?->htmlUpdatedAt;

        $hasIncomingHtml = array_key_exists('html', $input) && is_string($input['html']);
        if ($mode === DomainRecord::MODE_SINGLE_HTML && $hasIncomingHtml) {
            $writtenMeta = $this->writeHtmlAtomically($host, (string) $input['html']);
            $htmlSha256 = $writtenMeta['sha256'];
            $htmlSizeBytes = $writtenMeta['size_bytes'];
            $htmlUpdatedAt = $now;
        }

        $zipDocroot = $existing?->zipDocroot ?? '';
        $zipSha256 = $existing?->zipSha256;
        $zipSizeBytes = $existing?->zipSizeBytes ?? 0;
        $zipFileCount = $existing?->zipFileCount ?? 0;
        $zipUpdatedAt = $existing?->zipUpdatedAt;
        $zipSpaFallback = array_key_exists('zip_spa_fallback', $input)
            ? (bool) $input['zip_spa_fallback']
            : ($existing?->zipSpaFallback ?? false);
        $zipSourceType = $existing?->zipSourceType ?? DomainRecord::ZIP_SOURCE_UPLOAD;
        $zipSourceUrl = $existing?->zipSourceUrl;

        $record = new DomainRecord(
            host: $host,
            enabled: $enabled,
            mode: $mode,
            aliases: $aliases,
            canonicalRedirect: $canonicalRedirect,
            cachePublic: $cachePublic,
            cacheTtlSec: $cacheTtlSec,
            seoAllowBots: $seoAllowBots,
            htmlSha256: $htmlSha256,
            htmlSizeBytes: $htmlSizeBytes,
            htmlUpdatedAt: $htmlUpdatedAt,
            proxyTargetUrl: $proxyTargetUrl,
            proxyPathMode: $proxyPathMode,
            proxyRewriteRedirects: $proxyRewriteRedirects,
            proxyTimeoutSec: $proxyTimeoutSec,
            proxyMaxBytes: $proxyMaxBytes,
            notes: $notes,
            createdAt: $existing?->createdAt ?? $now,
            updatedAt: $now,
            zipDocroot: $zipDocroot,
            zipSha256: $zipSha256,
            zipSizeBytes: $zipSizeBytes,
            zipFileCount: $zipFileCount,
            zipUpdatedAt: $zipUpdatedAt,
            zipSpaFallback: $zipSpaFallback,
            zipSourceType: $zipSourceType,
            zipSourceUrl: $zipSourceUrl
        );

        $saved = $this->store->upsert($record);

        $hostsToPurge = array_values(array_unique(array_merge(
            [$host],
            $aliases,
            $existing?->aliases ?? []
        )));
        $purgedFiles = $this->purgeHostsCache($hostsToPurge);
        $compiledCount = $this->rebuildRegistry();

        $out = $saved->toArray();
        $out['html_present'] = $saved->mode === DomainRecord::MODE_SINGLE_HTML
            ? $this->hasHtmlFile($saved->host)
            : false;
        $out['zip_present'] = $saved->mode === DomainRecord::MODE_ZIP_SITE
            ? $this->hasZipFile($saved->host)
            : false;

        return [
            'created' => $existing === null,
            'domain' => $out,
            'purged_cache_files' => $purgedFiles,
            'compiled_hosts' => $compiledCount,
        ];
    }

    /**
     * Reads the stored Single-HTML document for a managed domain.
     *
     * @return array<string, mixed>
     */
    public function getHtml(string $rawHost): array
    {
        $host = $this->sanitizeHostOrFail($rawHost, 'host');
        $record = $this->store->findByHost($host);
        if ($record === null) {
            throw new \InvalidArgumentException(sprintf("Domain '%s' was not found.", $host));
        }

        $html = $this->readHtmlContent($host);

        return [
            'host' => $host,
            'mode' => $record->mode,
            'html' => $html ?? '',
            'html_present' => $html !== null,
            'size_bytes' => $html !== null ? strlen($html) : 0,
            'sha256' => $html !== null ? hash('sha256', $html) : null,
            'max_html_bytes' => $this->maxHtmlBytes,
        ];
    }

    /**
     * Atomically writes the Single-HTML document for an existing domain, updates metadata,
     * recompiles the OPcache DomainRegistry, and purges cached public files.
     *
     * @return array<string, mixed>
     */
    public function setHtml(string $rawHost, string $html): array
    {
        $this->assertWritable();

        $host = $this->sanitizeHostOrFail($rawHost, 'host');
        $record = $this->store->findByHost($host);
        if ($record === null) {
            throw new \InvalidArgumentException(sprintf("Domain '%s' was not found.", $host));
        }
        if ($record->mode !== DomainRecord::MODE_SINGLE_HTML) {
            throw new \InvalidArgumentException(
                sprintf("Domain '%s' is in '%s' mode. Switch mode to 'single_html' before setting HTML.", $host, $record->mode)
            );
        }

        $now = gmdate('c');
        $meta = $this->writeHtmlAtomically($host, $html);
        $this->store->updateHtmlMetadata($host, $meta['sha256'], $meta['size_bytes'], $now, $now);

        $hostsToPurge = array_values(array_unique(array_merge([$host], $record->aliases)));
        $purgedFiles = $this->purgeHostsCache($hostsToPurge);
        $compiledCount = $this->rebuildRegistry();

        return [
            'host' => $host,
            'sha256' => $meta['sha256'],
            'size_bytes' => $meta['size_bytes'],
            'html_updated_at' => $now,
            'purged_cache_files' => $purgedFiles,
            'compiled_hosts' => $compiledCount,
        ];
    }

    /**
     * Stages a sequential base64 chunk of a site ZIP archive outside public/.
     *
     * @param array<string, mixed> $params
     * @return array<string, mixed>
     */
    public function stageZip(array $params): array
    {
        $this->assertWritable();
        return $this->zipService->stageZipChunk($params);
    }

    /**
     * Safely downloads a ZIP archive from a GitHub repository URL or direct HTTPS `.zip` URL
     * into private staging, runs folder-tree inspection, and returns `upload_id` + folder tree.
     *
     * @param (callable(string): string[])|null $dnsResolver
     * @param (callable(string, string, int, string, string, int): array{status: int, headers: array<string, string>, bytes_written: int})|null $httpFetcher
     * @return array<string, mixed>
     */
    public function fetchZipFromUrl(
        string $rawUrl,
        ?string $branch = null,
        ?string $expectedSha256 = null,
        ?callable $dnsResolver = null,
        ?callable $httpFetcher = null
    ): array {
        $this->assertWritable();
        $blockedHosts = $this->allSelfBlockedHosts();
        return $this->zipService->fetchZipFromUrl(
            $rawUrl,
            $branch,
            $expectedSha256,
            $blockedHosts,
            $dnsResolver,
            $httpFetcher
        );
    }

    /**
     * Inspects folders and candidate document roots inside either a staged `upload_id`
     * or an already-published `zip_site` domain archive (`host`).
     *
     * @return array<string, mixed>
     */
    public function inspectZip(?string $uploadId = null, ?string $rawHost = null, ?string $selectedDocroot = null): array
    {
        $cleanUploadId = trim((string) ($uploadId ?? ''));
        if ($cleanUploadId !== '') {
            return $this->zipService->inspectStagedUpload($cleanUploadId, $selectedDocroot);
        }

        $cleanHost = trim((string) ($rawHost ?? ''));
        if ($cleanHost === '') {
            throw new \InvalidArgumentException('Either upload_id or host is required to inspect a ZIP archive.');
        }

        $host = $this->sanitizeHostOrFail($cleanHost, 'host');
        $record = $this->store->findByHost($host);
        if ($record === null) {
            throw new \InvalidArgumentException(sprintf("Domain '%s' was not found.", $host));
        }

        if (!$this->hasZipFile($host)) {
            throw new \InvalidArgumentException(sprintf("No published site.zip archive exists for domain '%s'.", $host));
        }

        $docrootToInspect = $selectedDocroot !== null ? $selectedDocroot : $record->zipDocroot;
        $inspection = $this->zipService->inspectZipFolders($this->resolveZipFilePath($host), $docrootToInspect);
        $inspection['host'] = $host;
        $inspection['zip_docroot'] = $record->zipDocroot;
        $inspection['zip_spa_fallback'] = $record->zipSpaFallback;
        $inspection['zip_sha256'] = $record->zipSha256;
        $inspection['zip_size_bytes'] = $record->zipSizeBytes;
        $inspection['zip_source_type'] = $record->zipSourceType;
        $inspection['zip_source_url'] = $record->zipSourceUrl;

        return $inspection;
    }

    /**
     * Atomically publishes a completed staged ZIP upload (`upload_id`) with the chosen `zip_docroot`
     * to a new or existing domain, updates SQLite metadata, purges public caches, and recompiles
     * the OPcache DomainRegistry.
     *
     * @param array<string, mixed> $input
     * @return array<string, mixed>
     */
    public function publishZip(array $input): array
    {
        $this->assertWritable();

        $host = $this->sanitizeHostOrFail((string) ($input['host'] ?? ''), 'host');
        $uploadId = trim((string) ($input['upload_id'] ?? ''));
        if ($uploadId === '') {
            throw new \InvalidArgumentException('upload_id is required to publish a ZIP site.');
        }

        $rawDocroot = (string) ($input['zip_docroot'] ?? '');
        $existing = $this->store->findByHost($host);
        $now = gmdate('c');

        $enabled = array_key_exists('enabled', $input)
            ? (bool) $input['enabled']
            : ($existing?->enabled ?? true);

        $canonicalRedirect = array_key_exists('canonical_redirect', $input)
            ? (bool) $input['canonical_redirect']
            : ($existing?->canonicalRedirect ?? true);

        $cachePublic = array_key_exists('cache_public', $input)
            ? (bool) $input['cache_public']
            : ($existing?->cachePublic ?? true);

        $cacheTtlSec = array_key_exists('cache_ttl_sec', $input)
            ? max(0, min(86400 * 30, (int) $input['cache_ttl_sec']))
            : ($existing?->cacheTtlSec ?? 3600);

        $seoAllowBots = array_key_exists('seo_allow_bots', $input)
            ? (bool) $input['seo_allow_bots']
            : ($existing?->seoAllowBots ?? false);

        $zipSpaFallback = array_key_exists('zip_spa_fallback', $input)
            ? (bool) $input['zip_spa_fallback']
            : ($existing?->zipSpaFallback ?? false);

        $notes = array_key_exists('notes', $input)
            ? mb_substr(trim((string) $input['notes']), 0, 500)
            : ($existing?->notes ?? '');

        $aliases = array_key_exists('aliases', $input)
            ? $this->normalizeAliases($input['aliases'], $host)
            : ($existing?->aliases ?? []);
        $this->assertNoHostCollisions($host, $aliases);

        $overrideSourceType = isset($input['zip_source_type']) && is_string($input['zip_source_type']) && trim($input['zip_source_type']) !== ''
            ? strtolower(trim($input['zip_source_type']))
            : null;
        $overrideSourceUrl = isset($input['zip_source_url']) && is_string($input['zip_source_url']) && trim($input['zip_source_url']) !== ''
            ? trim($input['zip_source_url'])
            : null;

        $published = $this->zipService->publishStagedZip(
            $host,
            $uploadId,
            $rawDocroot,
            $overrideSourceType,
            $overrideSourceUrl
        );

        $record = new DomainRecord(
            host: $host,
            enabled: $enabled,
            mode: DomainRecord::MODE_ZIP_SITE,
            aliases: $aliases,
            canonicalRedirect: $canonicalRedirect,
            cachePublic: $cachePublic,
            cacheTtlSec: $cacheTtlSec,
            seoAllowBots: $seoAllowBots,
            htmlSha256: $existing?->htmlSha256,
            htmlSizeBytes: $existing?->htmlSizeBytes ?? 0,
            htmlUpdatedAt: $existing?->htmlUpdatedAt,
            proxyTargetUrl: $existing?->proxyTargetUrl,
            proxyPathMode: $existing?->proxyPathMode ?? DomainRecord::PATH_MODE_PASSTHROUGH,
            proxyRewriteRedirects: $existing?->proxyRewriteRedirects ?? true,
            proxyTimeoutSec: $existing?->proxyTimeoutSec ?? 12,
            proxyMaxBytes: $existing?->proxyMaxBytes ?? (5 * 1024 * 1024),
            notes: $notes,
            createdAt: $existing?->createdAt ?? $now,
            updatedAt: $now,
            zipDocroot: $published['zip_docroot'],
            zipSha256: $published['zip_sha256'],
            zipSizeBytes: $published['zip_size_bytes'],
            zipFileCount: $published['zip_file_count'],
            zipUpdatedAt: $now,
            zipSpaFallback: $zipSpaFallback,
            zipSourceType: $published['zip_source_type'],
            zipSourceUrl: $published['zip_source_url']
        );

        $saved = $this->store->upsert($record);

        $hostsToPurge = array_values(array_unique(array_merge(
            [$host],
            $aliases,
            $existing?->aliases ?? []
        )));
        $purgedFiles = $this->purgeHostsCache($hostsToPurge);
        $compiledCount = $this->rebuildRegistry();

        $out = $saved->toArray();
        $out['html_present'] = false;
        $out['zip_present'] = $this->hasZipFile($saved->host);

        $zipForms = (new FormManager($this->security, $this->config, $this))
            ->inspectZipForms($this->resolveZipFilePath($saved->host));

        return [
            'created' => $existing === null,
            'domain' => $out,
            'zip_docroot' => $published['zip_docroot'],
            'zip_sha256' => $published['zip_sha256'],
            'zip_size_bytes' => $published['zip_size_bytes'],
            'zip_file_count' => $published['zip_file_count'],
            'zip_source_type' => $published['zip_source_type'],
            'zip_source_url' => $published['zip_source_url'],
            'zip_spa_fallback' => $zipSpaFallback,
            'has_index_html' => $published['has_index_html'],
            'warnings' => $published['warnings'],
            'discovered_forms' => $zipForms['valid_forms'],
            'invalid_forms' => $zipForms['invalid_forms'],
            'purged_cache_files' => $purgedFiles,
            'compiled_hosts' => $compiledCount,
        ];
    }

    /**
     * Switches `zip_docroot` (and optionally `zip_spa_fallback`) on an existing `zip_site` domain
     * without re-uploading `site.zip`, purges public caches, and recompiles the OPcache registry.
     *
     * @return array<string, mixed>
     */
    public function setZipDocroot(string $rawHost, string $rawDocroot, ?bool $zipSpaFallback = null): array
    {
        $this->assertWritable();

        $host = $this->sanitizeHostOrFail($rawHost, 'host');
        $record = $this->store->findByHost($host);
        if ($record === null) {
            throw new \InvalidArgumentException(sprintf("Domain '%s' was not found.", $host));
        }
        if ($record->mode !== DomainRecord::MODE_ZIP_SITE) {
            throw new \InvalidArgumentException(
                sprintf("Domain '%s' is in '%s' mode. Publish a ZIP archive before switching zip_docroot.", $host, $record->mode)
            );
        }
        if (!$this->hasZipFile($host)) {
            throw new \InvalidArgumentException(sprintf("No published site.zip archive exists for domain '%s'.", $host));
        }

        $docroot = $this->zipService->normalizeDocroot($rawDocroot);
        $inspection = $this->zipService->inspectZipFolders($this->resolveZipFilePath($host), $docroot);
        $selectedInfo = $inspection['selected_docroot_info'];
        if (!is_array($selectedInfo)) {
            throw new \InvalidArgumentException(
                sprintf("Selected document root '%s' does not exist in site.zip.", $docroot === '' ? '/' : $docroot)
            );
        }
        $fileCount = (int) ($selectedInfo['total_files'] ?? 0);
        if ($fileCount < 1) {
            throw new \InvalidArgumentException(
                sprintf("Selected document root '%s' contains no servable static files.", $docroot === '' ? '/' : $docroot)
            );
        }

        $spaFallback = $zipSpaFallback ?? $record->zipSpaFallback;
        $now = gmdate('c');
        $this->store->updateZipDocroot($host, $docroot, $fileCount, $spaFallback, $now, $now);

        $hostsToPurge = array_values(array_unique(array_merge([$host], $record->aliases)));
        $purgedFiles = $this->purgeHostsCache($hostsToPurge);
        $compiledCount = $this->rebuildRegistry();

        $updated = $this->store->findByHost($host) ?? $record;
        $out = $updated->toArray();
        $out['html_present'] = false;
        $out['zip_present'] = true;

        return [
            'host' => $host,
            'domain' => $out,
            'zip_docroot' => $docroot,
            'zip_file_count' => $fileCount,
            'zip_spa_fallback' => $spaFallback,
            'has_index_html' => (bool) ($selectedInfo['has_index_html'] ?? false),
            'warnings' => is_array($inspection['warnings'] ?? null) ? $inspection['warnings'] : [],
            'zip_updated_at' => $now,
            'purged_cache_files' => $purgedFiles,
            'compiled_hosts' => $compiledCount,
        ];
    }

    /**
     * Deletes a managed domain, removes its stored HTML and ZIP files, purges its public cache,
     * and recompiles the OPcache DomainRegistry.
     *
     * @return array<string, mixed>
     */
    public function deleteDomain(string $rawHost): array
    {
        $this->assertWritable();

        $host = $this->sanitizeHostOrFail($rawHost, 'host');
        $existing = $this->store->findByHost($host);
        if ($existing === null) {
            throw new \InvalidArgumentException(sprintf("Domain '%s' was not found.", $host));
        }

        $deleted = $this->store->delete($host);
        $this->deleteHtmlFile($host);
        $this->zipService->deleteSiteZip($host);
        (new FormStore($this->domainsStorageDir, $this->cacheConfig->sqliteJournalMode))->deleteDomainForms($host);

        $hostsToPurge = array_values(array_unique(array_merge([$host], $existing->aliases)));
        $purgedFiles = $this->purgeHostsCache($hostsToPurge);
        $compiledCount = $this->rebuildRegistry();

        return [
            'host' => $host,
            'deleted' => $deleted,
            'purged_cache_files' => $purgedFiles,
            'compiled_hosts' => $compiledCount,
        ];
    }

    /**
     * Purges public cache files for a specific managed domain (and its aliases),
     * or for all managed domains when `$rawHost` is empty.
     *
     * @return array<string, mixed>
     */
    public function purgeCache(string $rawHost = ''): array
    {
        $this->assertWritable();

        $trimmed = trim($rawHost);
        $hostsToPurge = [];

        if ($trimmed !== '') {
            $host = $this->sanitizeHostOrFail($trimmed, 'host');
            $record = $this->store->findByHost($host);
            $hostsToPurge[] = $host;
            if ($record !== null) {
                $hostsToPurge = array_merge($hostsToPurge, $record->aliases);
            }
        } else {
            foreach ($this->store->listAll() as $record) {
                $hostsToPurge[] = $record->host;
                $hostsToPurge = array_merge($hostsToPurge, $record->aliases);
            }
        }

        $hostsToPurge = array_values(array_unique($hostsToPurge));
        $purgedFiles = $this->purgeHostsCache($hostsToPurge);

        return [
            'hosts' => $hostsToPurge,
            'purged_cache_files' => $purgedFiles,
        ];
    }

    /**
     * Merges static `$config['domains']` entries with dynamic SQLite records and
     * atomically recompiles `config/domains.cache.php`.
     *
     * @return int Total compiled host + alias entries in DomainRegistry.
     */
    public function rebuildRegistry(): int
    {
        $merged = is_array($this->config['domains'] ?? null) ? $this->config['domains'] : [];

        foreach ($this->store->listAll() as $record) {
            $htmlFilePath = $record->mode === DomainRecord::MODE_SINGLE_HTML
                ? $this->resolveHtmlFilePath($record->host)
                : null;
            $zipFilePath = $record->mode === DomainRecord::MODE_ZIP_SITE
                ? $this->resolveZipFilePath($record->host)
                : null;
            $merged[$record->host] = $record->toRegistryEntry($htmlFilePath, $zipFilePath);
        }

        $this->registry->rebuild($merged);
        return count($this->registry->all());
    }

    /**
     * Resolves the confined disk path for a domain's Single-HTML payload outside public/.
     */
    public function resolveHtmlFilePath(string $host): string
    {
        $safeHost = $this->sanitizeHostOrFail($host, 'host');
        return $this->domainsStorageDir
            . DIRECTORY_SEPARATOR . $safeHost
            . DIRECTORY_SEPARATOR . 'index.html';
    }

    public function hasHtmlFile(string $host): bool
    {
        $path = $this->resolveHtmlFilePath($host);
        clearstatcache(true, $path);
        return !is_link($path) && is_file($path) && is_readable($path);
    }

    /**
     * Resolves the confined disk path for a domain's ZIP site archive outside public/.
     */
    public function resolveZipFilePath(string $host): string
    {
        $safeHost = $this->sanitizeHostOrFail($host, 'host');
        return $this->domainsStorageDir
            . DIRECTORY_SEPARATOR . $safeHost
            . DIRECTORY_SEPARATOR . 'site.zip';
    }

    public function hasZipFile(string $host): bool
    {
        $path = $this->resolveZipFilePath($host);
        clearstatcache(true, $path);
        return !is_link($path) && is_file($path) && is_readable($path);
    }

    public function readHtmlContent(string $host): ?string
    {
        $path = $this->resolveHtmlFilePath($host);
        clearstatcache(true, $path);
        if (is_link($path) || !is_file($path) || !is_readable($path)) {
            return null;
        }

        $realBase = realpath($this->domainsStorageDir);
        $realFile = realpath($path);
        if ($realBase === false || $realFile === false || !str_starts_with($realFile, $realBase . DIRECTORY_SEPARATOR)) {
            throw new \RuntimeException('Stored HTML path failed directory confinement verification.');
        }

        $content = @file_get_contents($realFile);
        return is_string($content) ? $content : null;
    }

    /**
     * @return string[]
     */
    public function configuredManagementHosts(): array
    {
        $raw = $this->config['management_hosts'] ?? [];
        if (!is_array($raw)) {
            return [];
        }

        $result = [];
        foreach ($raw as $item) {
            if (!is_string($item) || trim($item) === '') {
                continue;
            }
            try {
                $result[] = SafePath::sanitizeHost($item);
            } catch (CacheSecurityException) {
                // Skip malformed static entries
            }
        }

        return array_values(array_unique($result));
    }

    /**
     * @return array{sha256: string, size_bytes: int, path: string}
     */
    private function writeHtmlAtomically(string $host, string $html): array
    {
        $size = strlen($html);
        if ($size === 0) {
            throw new \InvalidArgumentException('HTML content cannot be empty.');
        }
        if ($size > $this->maxHtmlBytes) {
            throw new \InvalidArgumentException(
                sprintf('HTML content exceeds maximum allowed size of %d bytes.', $this->maxHtmlBytes)
            );
        }
        if (str_contains($html, "\0")) {
            throw new \InvalidArgumentException('HTML content must not contain null bytes.');
        }

        if (!is_dir($this->domainsStorageDir)) {
            if (!@mkdir($this->domainsStorageDir, 0750, true) && !is_dir($this->domainsStorageDir)) {
                throw new \RuntimeException('Failed to create private domains storage directory.');
            }
        }

        $realBase = realpath($this->domainsStorageDir);
        if ($realBase === false || !is_dir($realBase) || is_link($this->domainsStorageDir)) {
            throw new \RuntimeException('Invalid private domains storage directory.');
        }

        $hostDir = $realBase . DIRECTORY_SEPARATOR . $host;
        if (!is_dir($hostDir)) {
            if (is_link($hostDir)) {
                throw new \RuntimeException('Domain storage path must not be a symbolic link.');
            }
            if (!@mkdir($hostDir, 0750, true) && !is_dir($hostDir)) {
                throw new \RuntimeException(sprintf("Failed to create domain HTML directory for '%s'.", $host));
            }
        }

        $realHostDir = realpath($hostDir);
        if ($realHostDir === false || !str_starts_with($realHostDir, $realBase . DIRECTORY_SEPARATOR)) {
            throw new \RuntimeException('Domain HTML directory failed confinement verification.');
        }

        $targetPath = $realHostDir . DIRECTORY_SEPARATOR . 'index.html';
        if (is_link($targetPath)) {
            throw new \RuntimeException('Target HTML file must not be a symbolic link.');
        }

        $tmpPath = $realHostDir . DIRECTORY_SEPARATOR . '.index.' . bin2hex(random_bytes(8)) . '.tmp';
        $written = @file_put_contents($tmpPath, $html, LOCK_EX);
        if ($written === false || $written !== $size) {
            @unlink($tmpPath);
            throw new \RuntimeException('Failed to write temporary HTML file.');
        }

        @chmod($tmpPath, 0640);
        if (!@rename($tmpPath, $targetPath)) {
            @unlink($tmpPath);
            throw new \RuntimeException('Failed to atomically publish domain HTML file.');
        }

        clearstatcache(true, $targetPath);

        return [
            'sha256' => hash('sha256', $html),
            'size_bytes' => $size,
            'path' => $targetPath,
        ];
    }

    private function deleteHtmlFile(string $host): void
    {
        $path = $this->resolveHtmlFilePath($host);
        clearstatcache(true, $path);
        if (is_file($path) && !is_link($path)) {
            @unlink($path);
        }

        $dir = dirname($path);
        clearstatcache(true, $dir);
        if (is_dir($dir) && !is_link($dir)) {
            $entries = @scandir($dir);
            if (is_array($entries) && count($entries) <= 2) {
                @rmdir($dir);
            }
        }
    }

    /**
     * @param string[] $hosts
     */
    private function purgeHostsCache(array $hosts): int
    {
        $total = 0;
        foreach ($hosts as $host) {
            try {
                $total += $this->publicCache->purgeDomain($host);
            } catch (\Throwable) {
                // Non-fatal if public cache directory has not been created yet
            }
        }
        return $total;
    }

    /**
     * @param mixed $rawAliases
     * @return string[]
     */
    private function normalizeAliases(mixed $rawAliases, string $primaryHost): array
    {
        if ($rawAliases === null || $rawAliases === '') {
            return [];
        }

        if (is_string($rawAliases)) {
            $items = preg_split('/[\s,;]+/', trim($rawAliases)) ?: [];
        } elseif (is_array($rawAliases)) {
            $items = $rawAliases;
        } else {
            throw new \InvalidArgumentException('aliases must be an array of hostnames or comma-separated string.');
        }

        $normalized = [];
        foreach ($items as $raw) {
            if (!is_string($raw) || trim($raw) === '') {
                continue;
            }
            $alias = $this->sanitizeHostOrFail($raw, 'alias');
            if ($alias !== $primaryHost) {
                $normalized[] = $alias;
            }
        }

        $unique = array_values(array_unique($normalized));
        if (count($unique) > self::DEFAULT_MAX_ALIASES) {
            throw new \InvalidArgumentException(
                sprintf('A domain may have at most %d aliases.', self::DEFAULT_MAX_ALIASES)
            );
        }

        return $unique;
    }

    /**
     * Prevents a domain's host or aliases from colliding with another managed domain.
     *
     * @param string[] $aliases
     */
    private function assertNoHostCollisions(string $host, array $aliases): void
    {
        $claimed = array_merge([$host], $aliases);
        foreach ($this->store->listAll() as $other) {
            if ($other->host === $host) {
                continue;
            }
            $otherHosts = array_merge([$other->host], $other->aliases);
            foreach ($claimed as $candidate) {
                if (in_array($candidate, $otherHosts, true)) {
                    throw new \InvalidArgumentException(
                        sprintf("Hostname '%s' is already assigned to domain '%s'.", $candidate, $other->host)
                    );
                }
            }
        }
    }

    private function sanitizeHostOrFail(string $raw, string $field): string
    {
        try {
            $host = SafePath::sanitizeHost($raw);
        } catch (CacheSecurityException $e) {
            throw new \InvalidArgumentException(sprintf("Invalid %s '%s': %s", $field, $raw, $e->getMessage()), 0, $e);
        }

        if (!str_contains($host, '.')) {
            throw new \InvalidArgumentException(
                sprintf("Invalid %s '%s': must be a fully-qualified domain name.", $field, $raw)
            );
        }

        return $host;
    }

    /**
     * Collects all hostnames managed by this PapiHost instance (management hosts + managed domains + aliases)
     * to prevent outbound self-fetching loops during remote ZIP downloads.
     *
     * @return string[]
     */
    private function allSelfBlockedHosts(): array
    {
        $hosts = $this->configuredManagementHosts();
        foreach ($this->store->listAll() as $record) {
            $hosts[] = $record->host;
            foreach ($record->aliases as $alias) {
                $hosts[] = $alias;
            }
        }
        return array_values(array_unique($hosts));
    }

    private function assertWritable(): void
    {
        if ($this->security->isReadOnly()) {
            throw new \RuntimeException('Host is configured in read-only mode.');
        }
    }
}
