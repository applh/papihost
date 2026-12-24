<?php
declare(strict_types=1);

namespace PapiHost\Forms;

use PapiHost\Cache\CacheConfig;
use PapiHost\Cache\PublicPageCache;
use PapiHost\Cache\SafePath;
use PapiHost\Domains\DomainManager;
use PapiHost\Domains\DomainRecord;
use PapiHost\Domains\ProxySecurityGuard;
use PapiHost\Security;

/**
 * Orchestrates Domain Form definitions across all PapiHost domain modes:
 *   1. Admin/MCP overrides stored in storage/domains/<host>/forms/<id>.json
 *   2. ZIP-embedded forms at .papihost/forms/<id>.json inside site.zip (lazy read, 1-inode safe)
 *   3. Proxy-synced forms fetched safely from <proxy_target_url>/.papihost/forms/<id>.json
 */
final class FormManager
{
    public const ZIP_FORMS_PREFIX = '.papihost/forms/';

    private readonly Security $security;
    /** @var array<string, mixed> */
    private readonly array $config;
    private readonly DomainManager $domainManager;
    private readonly FormStore $formStore;
    private readonly PublicPageCache $publicCache;

    /**
     * @param array<string, mixed> $config
     */
    public function __construct(
        Security $security,
        array $config,
        ?DomainManager $domainManager = null,
        ?FormStore $formStore = null
    ) {
        $this->security = $security;
        $this->config = $config;
        $cacheConfig = CacheConfig::fromArray($config);
        $this->domainManager = $domainManager ?? new DomainManager($security, $config);
        $this->formStore = $formStore ?? new FormStore(
            $this->domainManager->domainsStorageDir(),
            $cacheConfig->sqliteJournalMode
        );
        $this->publicCache = new PublicPageCache($cacheConfig);
    }

    public function formStore(): FormStore
    {
        return $this->formStore;
    }

    /**
     * Returns non-secret configured form capabilities (alias names only, never raw emails/URLs/secrets).
     *
     * @return array<string, mixed>
     */
    public function getCapabilities(): array
    {
        $formsCfg = is_array($this->config['forms'] ?? null) ? $this->config['forms'] : [];
        $emailAliases = is_array($formsCfg['email_aliases'] ?? null) ? array_keys($formsCfg['email_aliases']) : [];
        if ($emailAliases === []) {
            $emailAliases = ['default'];
        }
        $webhookAliases = is_array($formsCfg['webhook_aliases'] ?? null) ? array_keys($formsCfg['webhook_aliases']) : [];

        return [
            'enabled' => ($formsCfg['enabled'] ?? true) !== false,
            'schema_version' => FormSchemaValidator::SCHEMA_VERSION,
            'email_aliases' => array_values(array_map('strval', $emailAliases)),
            'webhook_aliases' => array_values(array_map('strval', $webhookAliases)),
            'field_types' => FormSchemaValidator::ALLOWED_FIELD_TYPES,
            'condition_operators' => FormSchemaValidator::ALLOWED_OPERATORS,
            'action_types' => FormSchemaValidator::ALLOWED_ACTION_TYPES,
            'max_json_bytes' => FormSchemaValidator::MAX_JSON_BYTES,
            'max_fields' => FormSchemaValidator::MAX_FIELDS,
            'max_actions' => FormSchemaValidator::MAX_ACTIONS,
            'builder_enabled' => ($formsCfg['builder_enabled'] ?? true) !== false,
            'builder_path' => is_string($formsCfg['builder_path'] ?? null) && trim($formsCfg['builder_path']) !== ''
                ? '/' . ltrim(trim($formsCfg['builder_path']), '/')
                : '/forms-builder',
            'zip_convention_path' => self::ZIP_FORMS_PREFIX . '<form_id>.json',
            'proxy_convention_path' => '/.papihost/forms/<form_id>.json',
            'runtime_script_path' => '/_forms/runtime.js',
        ];
    }

    /**
     * Resolves a single active form for a domain following hybrid precedence:
     *   override > zip_site (.papihost/forms/<id>.json) > proxy_sync
     *
     * @return array{
     *   form_id: string,
     *   source: 'override'|'zip_site'|'proxy_sync',
     *   spec: array<string, mixed>,
     *   public_projection: array<string, mixed>,
     *   version_hash: string
     * }|null
     */
    public function resolveForm(string $host, string $formId, ?string $zipFilePath = null, string $zipDocroot = ''): ?array
    {
        $safeHost = SafePath::sanitizeHost($host);
        $safeId = strtolower(trim($formId));
        if (!FormSchemaValidator::isValidSlug($safeId)) {
            return null;
        }

        // 1. Admin/MCP override in storage/domains/<host>/forms/<id>.json
        $override = $this->formStore->readFormSpec($safeHost, $safeId, false);
        if (is_array($override)) {
            $check = FormSchemaValidator::validate($override);
            if ($check['valid'] && is_array($check['normalized']) && is_array($check['public_projection'])) {
                return [
                    'form_id' => $safeId,
                    'source' => 'override',
                    'spec' => $check['normalized'],
                    'public_projection' => $check['public_projection'],
                    'version_hash' => (string) $check['version_hash'],
                ];
            }
        }

        // 2. ZIP archive embedded .papihost/forms/<id>.json (checking <zipDocroot>/.papihost/forms/ first)
        $resolvedZip = $zipFilePath ?? $this->domainManager->resolveZipFilePath($safeHost);
        if (is_file($resolvedZip) && !is_link($resolvedZip)) {
            $zipRaw = $this->readFormFromZip($resolvedZip, $safeId, $zipDocroot);
            if (is_string($zipRaw)) {
                $check = FormSchemaValidator::validate($zipRaw);
                if ($check['valid'] && is_array($check['normalized']) && is_array($check['public_projection'])) {
                    return [
                        'form_id' => $safeId,
                        'source' => 'zip_site',
                        'spec' => $check['normalized'],
                        'public_projection' => $check['public_projection'],
                        'version_hash' => (string) $check['version_hash'],
                    ];
                }
            }
        }

        // 3. Synced proxy origin form cache
        $synced = $this->formStore->readFormSpec($safeHost, $safeId, true);
        if (is_array($synced)) {
            $check = FormSchemaValidator::validate($synced);
            if ($check['valid'] && is_array($check['normalized']) && is_array($check['public_projection'])) {
                return [
                    'form_id' => $safeId,
                    'source' => 'proxy_sync',
                    'spec' => $check['normalized'],
                    'public_projection' => $check['public_projection'],
                    'version_hash' => (string) $check['version_hash'],
                ];
            }
        }

        return null;
    }

    /**
     * Lists all forms active on a managed domain across override, zip_site, and proxy_sync sources.
     *
     * @return array<string, mixed>
     */
    public function listDomainForms(string $rawHost): array
    {
        $domain = $this->requireDomain($rawHost);
        $host = $domain->host;

        $overrideIds = $this->formStore->listFormIds($host, false);
        $syncedIds = $this->formStore->listFormIds($host, true);
        $zipIds = $domain->mode === DomainRecord::MODE_ZIP_SITE && $this->domainManager->hasZipFile($host)
            ? $this->discoverZipFormIds($this->domainManager->resolveZipFilePath($host), $domain->zipDocroot)
            : [];

        $allIds = array_values(array_unique(array_merge($overrideIds, $zipIds, $syncedIds)));
        sort($allIds);

        $submissionCounts = $this->formStore->countSubmissionsByForm($host);
        $items = [];
        $invalidForms = [];

        foreach ($allIds as $id) {
            $resolved = $this->resolveForm($host, $id, null, $domain->zipDocroot);
            if ($resolved === null) {
                $invalidForms[] = $id;
                continue;
            }
            $spec = $resolved['spec'];
            $items[] = [
                'id' => $id,
                'source' => $resolved['source'],
                'has_override' => in_array($id, $overrideIds, true),
                'in_zip' => in_array($id, $zipIds, true),
                'in_proxy_sync' => in_array($id, $syncedIds, true),
                'title' => (string) ($spec['public']['title'] ?? $id),
                'fields_count' => count((array) ($spec['public']['fields'] ?? [])),
                'actions' => array_map(
                    static fn(array $a): string => (string) ($a['type'] ?? ''),
                    (array) ($spec['private']['actions'] ?? [])
                ),
                'version_hash' => $resolved['version_hash'],
                'submissions_count' => $submissionCounts[$id] ?? 0,
                'embed_snippet' => self::buildEmbedSnippet($id),
            ];
        }

        return [
            'host' => $host,
            'mode' => $domain->mode,
            'count' => count($items),
            'forms' => $items,
            'invalid_forms' => $invalidForms,
            'capabilities' => $this->getCapabilities(),
        ];
    }

    /**
     * Fetches a single form definition for a managed domain.
     *
     * @return array<string, mixed>
     */
    public function getDomainForm(string $rawHost, string $formId): array
    {
        $domain = $this->requireDomain($rawHost);
        $resolved = $this->resolveForm($domain->host, $formId, null, $domain->zipDocroot);
        if ($resolved === null) {
            throw new \InvalidArgumentException(sprintf("Form '%s' was not found on domain '%s'.", $formId, $domain->host));
        }

        $counts = $this->formStore->countSubmissionsByForm($domain->host);

        return [
            'host' => $domain->host,
            'form_id' => $resolved['form_id'],
            'source' => $resolved['source'],
            'version_hash' => $resolved['version_hash'],
            'submissions_count' => $counts[$resolved['form_id']] ?? 0,
            'spec' => $resolved['spec'],
            'public_projection' => $resolved['public_projection'],
            'embed_snippet' => self::buildEmbedSnippet($resolved['form_id']),
        ];
    }

    /**
     * Validates and atomically stores a form JSON override for a managed domain.
     *
     * @param string|array<string, mixed> $formSpec
     * @return array<string, mixed>
     */
    public function upsertDomainForm(string $rawHost, string|array $formSpec): array
    {
        $this->assertWritable();
        $domain = $this->requireDomain($rawHost);

        $check = FormSchemaValidator::validate($formSpec);
        if (!$check['valid'] || !is_array($check['normalized'])) {
            throw new \InvalidArgumentException('Invalid form schema: ' . implode(' ', $check['errors']));
        }

        $spec = $check['normalized'];
        $formId = (string) $spec['id'];
        $saved = $this->formStore->writeFormSpec($domain->host, $formId, $spec, false);
        $this->purgeFormPublicCache($domain);

        return [
            'host' => $domain->host,
            'form_id' => $formId,
            'source' => 'override',
            'version_hash' => $check['version_hash'],
            'size_bytes' => $saved['size_bytes'],
            'spec' => $spec,
            'embed_snippet' => self::buildEmbedSnippet($formId),
        ];
    }

    /**
     * Removes a stored form override (and optional synced cache) for a managed domain.
     *
     * @return array<string, mixed>
     */
    public function deleteDomainForm(string $rawHost, string $formId, bool $includeSynced = false): array
    {
        $this->assertWritable();
        $domain = $this->requireDomain($rawHost);
        $deletedOverride = $this->formStore->deleteFormSpec($domain->host, $formId, false);
        $deletedSynced = $includeSynced ? $this->formStore->deleteFormSpec($domain->host, $formId, true) : false;
        $this->purgeFormPublicCache($domain);

        return [
            'host' => $domain->host,
            'form_id' => strtolower(trim($formId)),
            'deleted_override' => $deletedOverride,
            'deleted_synced' => $deletedSynced,
        ];
    }

    /**
     * Discovers and validates forms from a domain's source:
     *   - zip_site: scans .papihost/forms/*.json inside site.zip
     *   - proxy: fetches /.papihost/forms/index.json (or explicit form_ids[]) via ProxySecurityGuard + IP pinning
     *
     * @param string[] $explicitFormIds Optional form IDs to fetch on proxy domains if no index.json exists.
     * @param (callable(string): string[])|null $dnsResolver Optional custom DNS resolver for CLI tests.
     * @param (callable(string, string, int, string): array{status: int, body: string})|null $httpTransport Optional HTTP transport for CLI tests.
     * @return array<string, mixed>
     */
    public function syncDomainForms(
        string $rawHost,
        array $explicitFormIds = [],
        ?callable $dnsResolver = null,
        ?callable $httpTransport = null
    ): array {
        $this->assertWritable();
        $domain = $this->requireDomain($rawHost);

        if ($domain->mode === DomainRecord::MODE_ZIP_SITE) {
            if (!$this->domainManager->hasZipFile($domain->host)) {
                throw new \InvalidArgumentException(sprintf("Domain '%s' has no published site.zip archive.", $domain->host));
            }
            $summary = $this->inspectZipForms($this->domainManager->resolveZipFilePath($domain->host), $domain->zipDocroot);
            $this->purgeFormPublicCache($domain);
            return [
                'host' => $domain->host,
                'mode' => $domain->mode,
                'source' => 'zip_site',
                'discovered' => $summary['valid_forms'],
                'invalid' => $summary['invalid_forms'],
            ];
        }

        if ($domain->mode !== DomainRecord::MODE_PROXY || !is_string($domain->proxyTargetUrl) || $domain->proxyTargetUrl === '') {
            throw new \InvalidArgumentException(
                sprintf("Domain '%s' is in '%s' mode. Sync is supported for zip_site and proxy domains.", $domain->host, $domain->mode)
            );
        }

        $baseUrl = rtrim($domain->proxyTargetUrl, '/');
        $blockedHosts = array_values(array_unique(array_merge(
            [$domain->host],
            $domain->aliases,
            array_keys($this->domainManager->registry()->all())
        )));

        $candidateIds = [];
        foreach ($explicitFormIds as $rawId) {
            $slug = strtolower(trim((string) $rawId));
            if (FormSchemaValidator::isValidSlug($slug)) {
                $candidateIds[] = $slug;
            }
        }

        // If no explicit form IDs were supplied, try fetching /.papihost/forms/index.json
        if ($candidateIds === []) {
            $indexUrl = $baseUrl . '/.papihost/forms/index.json';
            $indexResp = $this->fetchRemoteJson($indexUrl, $blockedHosts, $dnsResolver, $httpTransport);
            if ($indexResp !== null) {
                $decodedIndex = json_decode($indexResp, true);
                $list = is_array($decodedIndex['forms'] ?? null)
                    ? $decodedIndex['forms']
                    : (is_array($decodedIndex) && array_is_list($decodedIndex) ? $decodedIndex : []);
                foreach ($list as $entry) {
                    $slug = is_string($entry) ? strtolower(trim($entry)) : strtolower(trim((string) ($entry['id'] ?? '')));
                    if (FormSchemaValidator::isValidSlug($slug)) {
                        $candidateIds[] = $slug;
                    }
                }
            }
        }

        $candidateIds = array_values(array_unique(array_slice($candidateIds, 0, 30)));
        if ($candidateIds === []) {
            return [
                'host' => $domain->host,
                'mode' => $domain->mode,
                'source' => 'proxy_sync',
                'synced' => [],
                'invalid' => [],
                'message' => 'No form IDs found in /.papihost/forms/index.json. Pass form_ids explicitly or attach forms via domains.forms.upsert.',
            ];
        }

        $synced = [];
        $invalid = [];

        foreach ($candidateIds as $formId) {
            $url = $baseUrl . '/.papihost/forms/' . $formId . '.json';
            $raw = $this->fetchRemoteJson($url, $blockedHosts, $dnsResolver, $httpTransport);
            if ($raw === null) {
                $invalid[] = ['id' => $formId, 'errors' => ['Remote form JSON could not be fetched (HTTP non-200 or unreachable).']];
                continue;
            }
            $check = FormSchemaValidator::validate($raw);
            if (!$check['valid'] || !is_array($check['normalized'])) {
                $invalid[] = ['id' => $formId, 'errors' => $check['errors']];
                continue;
            }
            if ((string) $check['normalized']['id'] !== $formId) {
                $invalid[] = ['id' => $formId, 'errors' => ['JSON id field does not match filename "' . $formId . '.json".']];
                continue;
            }
            $this->formStore->writeFormSpec($domain->host, $formId, $check['normalized'], true);
            $synced[] = [
                'id' => $formId,
                'title' => (string) ($check['normalized']['public']['title'] ?? $formId),
                'version_hash' => $check['version_hash'],
            ];
        }

        $this->purgeFormPublicCache($domain);

        return [
            'host' => $domain->host,
            'mode' => $domain->mode,
            'source' => 'proxy_sync',
            'synced' => $synced,
            'invalid' => $invalid,
        ];
    }

    /**
     * Lists submissions from per-domain SQLite for a managed domain.
     *
     * @return array<string, mixed>
     */
    public function listSubmissions(string $rawHost, string $formId = '', int $limit = 50, int $offset = 0): array
    {
        $domain = $this->requireDomain($rawHost);
        $data = $this->formStore->listSubmissions($domain->host, $formId, $limit, $offset);

        return [
            'host' => $domain->host,
            'form_id' => $formId !== '' ? strtolower(trim($formId)) : null,
            'total' => $data['total'],
            'count' => count($data['submissions']),
            'submissions' => $data['submissions'],
        ];
    }

    /**
     * Inspects `.papihost/forms/*.json` inside a site.zip archive without extracting files to disk.
     *
     * @return array{valid_forms: array<int, array<string, mixed>>, invalid_forms: array<int, array<string, mixed>>}
     */
    public function inspectZipForms(string $zipPath, string $zipDocroot = ''): array
    {
        $ids = $this->discoverZipFormIds($zipPath, $zipDocroot);
        $valid = [];
        $invalid = [];

        foreach ($ids as $id) {
            $raw = $this->readFormFromZip($zipPath, $id, $zipDocroot);
            if ($raw === null) {
                $invalid[] = ['id' => $id, 'errors' => ['Unable to read form JSON entry from archive.']];
                continue;
            }
            $check = FormSchemaValidator::validate($raw);
            if ($check['valid'] && is_array($check['normalized'])) {
                $valid[] = [
                    'id' => $id,
                    'title' => (string) ($check['normalized']['public']['title'] ?? $id),
                    'version_hash' => $check['version_hash'],
                ];
            } else {
                $invalid[] = ['id' => $id, 'errors' => $check['errors']];
            }
        }

        return ['valid_forms' => $valid, 'invalid_forms' => $invalid];
    }

    /**
     * Discovers valid form IDs located under `<zipDocroot>/.papihost/forms/<id>.json`
     * or `.papihost/forms/<id>.json` (at root or inside a single top-level wrapper folder).
     *
     * @return string[]
     */
    public function discoverZipFormIds(string $zipPath, string $zipDocroot = ''): array
    {
        if (!class_exists(\ZipArchive::class) || !is_file($zipPath) || is_link($zipPath)) {
            return [];
        }

        $safeDocroot = $this->normalizeSafeDocroot($zipDocroot);
        $docrootRegex = $safeDocroot !== ''
            ? '#^' . preg_quote($safeDocroot, '#') . '/\.papihost/forms/([a-z0-9][a-z0-9_-]{0,63})\.json$#'
            : null;

        $zip = new \ZipArchive();
        if ($zip->open($zipPath, \ZipArchive::RDONLY) !== true) {
            return [];
        }

        $ids = [];
        try {
            $count = min($zip->numFiles, 5000);
            for ($i = 0; $i < $count; $i++) {
                $name = (string) $zip->getNameIndex($i);
                $normalized = ltrim(str_replace('\\', '/', $name), '/');
                if (str_contains($normalized, '..') || str_contains($normalized, "\0")) {
                    continue;
                }
                if ($docrootRegex !== null && preg_match($docrootRegex, $normalized, $m) === 1) {
                    $ids[] = $m[1];
                    continue;
                }
                if (preg_match('#^(?:[^/]+/)?\.papihost/forms/([a-z0-9][a-z0-9_-]{0,63})\.json$#', $normalized, $m) === 1) {
                    $ids[] = $m[1];
                }
            }
        } finally {
            $zip->close();
        }

        $ids = array_values(array_unique($ids));
        sort($ids);
        return $ids;
    }

    /**
     * Reads `.papihost/forms/<formId>.json` safely from a ZIP archive with byte cap and symlink guard.
     * When `$zipDocroot` is set, `<zipDocroot>/.papihost/forms/<formId>.json` takes precedence over root fallback.
     */
    public function readFormFromZip(string $zipPath, string $formId, string $zipDocroot = ''): ?string
    {
        if (!class_exists(\ZipArchive::class) || !is_file($zipPath) || is_link($zipPath)) {
            return null;
        }
        $safeId = strtolower(trim($formId));
        if (!FormSchemaValidator::isValidSlug($safeId)) {
            return null;
        }

        $safeDocroot = $this->normalizeSafeDocroot($zipDocroot);
        $docrootTarget = $safeDocroot !== ''
            ? $safeDocroot . '/.papihost/forms/' . $safeId . '.json'
            : null;

        $zip = new \ZipArchive();
        if ($zip->open($zipPath, \ZipArchive::RDONLY) !== true) {
            return null;
        }

        try {
            $targetIndex = -1;
            $fallbackIndex = -1;
            $count = min($zip->numFiles, 5000);
            $regex = '#^(?:[^/]+/)?\.papihost/forms/' . preg_quote($safeId, '#') . '\.json$#';
            for ($i = 0; $i < $count; $i++) {
                $name = ltrim(str_replace('\\', '/', (string) $zip->getNameIndex($i)), '/');
                if (str_contains($name, '..') || str_contains($name, "\0")) {
                    continue;
                }
                if ($docrootTarget !== null && $name === $docrootTarget) {
                    $targetIndex = $i;
                    break;
                }
                if ($fallbackIndex < 0 && preg_match($regex, $name) === 1) {
                    $fallbackIndex = $i;
                    if ($docrootTarget === null) {
                        $targetIndex = $i;
                        break;
                    }
                }
            }

            if ($targetIndex < 0) {
                $targetIndex = $fallbackIndex;
            }

            if ($targetIndex < 0) {
                return null;
            }

            $opsys = 0;
            $attr = 0;
            if ($zip->getExternalAttributesIndex($targetIndex, $opsys, $attr)) {
                $posixMode = ($attr >> 16) & 0170000;
                if ($posixMode !== 0 && $posixMode !== 0100000) {
                    return null;
                }
            }

            $stat = $zip->statIndex($targetIndex);
            if (!is_array($stat) || (int) ($stat['size'] ?? 0) > FormSchemaValidator::MAX_JSON_BYTES) {
                return null;
            }

            $stream = method_exists($zip, 'getStreamIndex')
                ? $zip->getStreamIndex($targetIndex)
                : $zip->getStream((string) $stat['name']);
            if (!is_resource($stream)) {
                return null;
            }

            try {
                $buf = '';
                while (!feof($stream)) {
                    $chunk = fread($stream, 8192);
                    if ($chunk === false || $chunk === '') {
                        break;
                    }
                    $buf .= $chunk;
                    if (strlen($buf) > FormSchemaValidator::MAX_JSON_BYTES) {
                        return null;
                    }
                }
                return $buf;
            } finally {
                @fclose($stream);
            }
        } finally {
            $zip->close();
        }
    }

    public static function buildEmbedSnippet(string $formId): string
    {
        $safe = htmlspecialchars($formId, ENT_QUOTES, 'UTF-8');
        return sprintf("<papihost-form id=\"%s\"></papihost-form>\n<script defer src=\"/_forms/runtime.js\"></script>", $safe);
    }

    /**
     * Fetches a remote JSON file using ProxySecurityGuard + CURLOPT_RESOLVE IP pinning.
     *
     * @param string[] $blockedHosts
     * @param (callable(string): string[])|null $dnsResolver
     * @param (callable(string, string, int, string): array{status: int, body: string})|null $httpTransport
     */
    private function fetchRemoteJson(
        string $url,
        array $blockedHosts,
        ?callable $dnsResolver,
        ?callable $httpTransport
    ): ?string {
        $resolved = ProxySecurityGuard::resolveAndValidateTarget($url, $blockedHosts, $dnsResolver);

        if ($httpTransport !== null) {
            $resp = $httpTransport($resolved['normalized_url'], $resolved['host'], $resolved['port'], $resolved['pinned_ip']);
            if ((int) ($resp['status'] ?? 0) !== 200) {
                return null;
            }
            $body = (string) ($resp['body'] ?? '');
            return strlen($body) <= FormSchemaValidator::MAX_JSON_BYTES ? $body : null;
        }

        if (!function_exists('curl_init')) {
            throw new \RuntimeException('PHP cURL extension is required to sync remote proxy forms.');
        }

        $ch = curl_init($resolved['normalized_url']);
        if ($ch === false) {
            return null;
        }

        $body = '';
        $overflow = false;
        curl_setopt_array($ch, [
            CURLOPT_RETURNTRANSFER => false,
            CURLOPT_FOLLOWLOCATION => false,
            CURLOPT_CONNECTTIMEOUT => 5,
            CURLOPT_TIMEOUT => 10,
            CURLOPT_SSL_VERIFYPEER => true,
            CURLOPT_SSL_VERIFYHOST => 2,
            CURLOPT_RESOLVE => [sprintf('%s:%d:%s', $resolved['host'], $resolved['port'], $resolved['pinned_ip'])],
            CURLOPT_HTTPHEADER => [
                'Accept: application/json',
                'User-Agent: PapiHost-FormSync/1.0',
                'Via: ' . ProxySecurityGuard::PROXY_VIA_MARKER,
            ],
            CURLOPT_WRITEFUNCTION => static function ($chHandle, string $chunk) use (&$body, &$overflow): int {
                if (strlen($body) + strlen($chunk) > FormSchemaValidator::MAX_JSON_BYTES) {
                    $overflow = true;
                    return 0;
                }
                $body .= $chunk;
                return strlen($chunk);
            },
        ]);

        curl_exec($ch);
        $status = (int) curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
        curl_close($ch);

        if ($overflow || $status !== 200) {
            return null;
        }

        return $body;
    }

    private function requireDomain(string $rawHost): DomainRecord
    {
        $host = SafePath::sanitizeHost($rawHost);
        $record = $this->domainManager->store()->findByHost($host);
        if ($record === null) {
            throw new \InvalidArgumentException(sprintf("Domain '%s' was not found.", $host));
        }
        return $record;
    }

    private function purgeFormPublicCache(DomainRecord $domain): void
    {
        $hosts = array_values(array_unique(array_merge([$domain->host], $domain->aliases)));
        foreach ($hosts as $h) {
            try {
                $this->publicCache->purgeDomain($h);
            } catch (\Throwable) {
                // Non-fatal
            }
        }
    }

    private function normalizeSafeDocroot(string $rawDocroot): string
    {
        $trimmed = trim(str_replace('\\', '/', $rawDocroot), '/');
        if ($trimmed === '' || $trimmed === '.') {
            return '';
        }
        if (strlen($trimmed) > 512 || preg_match('/[\x00-\x1F\x7F]/', $trimmed) === 1) {
            return '';
        }
        $segments = explode('/', $trimmed);
        $clean = [];
        foreach ($segments as $seg) {
            if ($seg === '' || $seg === '.' || $seg === '..' || str_starts_with($seg, '.')) {
                return '';
            }
            $clean[] = $seg;
        }
        return implode('/', $clean);
    }

    private function assertWritable(): void
    {
        if ($this->security->isReadOnly()) {
            throw new \RuntimeException('Host is configured in read-only mode.');
        }
    }
}
