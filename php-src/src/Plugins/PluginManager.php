<?php
declare(strict_types=1);

namespace PapiHost\Plugins;

/**
 * High-level orchestrator for the PapiHost ZIP plugin ecosystem.
 *
 * Exposes all lifecycle operations to Application (`/api/plugins.*`) and
 * McpServer (`papihost_plugins_*`).
 */
final class PluginManager
{
    private readonly PluginStore $store;
    private readonly PluginArchiveService $archives;
    private readonly PluginRuntime $runtime;
    private readonly PluginSignatureVerifier $signatures;
    private readonly PluginRegistryService $registries;
    /** @var array<string, mixed> */
    private readonly array $config;

    /**
     * @param array<string, mixed> $config
     */
    public function __construct(array $config)
    {
        $this->config = $config;
        $pluginCfg = is_array($config['plugins'] ?? null) ? $config['plugins'] : [];
        $dataDir = rtrim((string) ($config['data_dir'] ?? $config['storage']['data_dir'] ?? (dirname(__DIR__, 2) . '/storage/data')), '/\\');
        $dbPath = (string) ($pluginCfg['sqlite_path'] ?? ($dataDir . '/plugins.sqlite'));
        $maxErrors = max(1, (int) ($pluginCfg['max_runtime_errors'] ?? 5));

        $this->store = new PluginStore($dbPath, $maxErrors);
        $this->archives = new PluginArchiveService($config);
        $this->runtime = new PluginRuntime($this->store, $this->archives, $config);
        $this->signatures = new PluginSignatureVerifier($config);
        $this->registries = new PluginRegistryService($config, $this->store);
    }

    public function runtime(): PluginRuntime
    {
        return $this->runtime;
    }

    public function store(): PluginStore
    {
        return $this->store;
    }

    public function archives(): PluginArchiveService
    {
        return $this->archives;
    }

    /**
     * Resolves and validates the manifest of a specific installed plugin version on disk.
     *
     * @return array<string, mixed>
     */
    public function resolveInstalledVersionManifest(string $slug, string $version): array
    {
        $cleanSlug = strtolower(trim($slug));
        $cleanVersion = trim($version);
        $dir = $this->archives->getInstalledVersionDir($cleanSlug, $cleanVersion);
        $manifestFile = $dir . '/plugin.json';
        if (!is_file($manifestFile) || is_link($manifestFile)) {
            throw new \InvalidArgumentException(sprintf("Plugin '%s' version '%s' is not installed on disk.", $cleanSlug, $cleanVersion));
        }
        $raw = json_decode((string) file_get_contents($manifestFile), true);
        $validation = PluginManifestValidator::validate($raw);
        if (!$validation['ok'] || !is_array($validation['normalized'])) {
            throw new \RuntimeException(sprintf("Manifest for '%s@%s' failed validation.", $cleanSlug, $cleanVersion));
        }
        return $validation['normalized'];
    }

    /**
     * @return array<string, mixed>
     */
    public function getSchema(): array
    {
        return [
            'ok' => true,
            'schema' => PluginManifestValidator::getSchemaMetadata(),
        ];
    }

    /**
     * @return array<string, mixed>
     */
    public function getCapabilities(): array
    {
        $pluginCfg = is_array($this->config['plugins'] ?? null) ? $this->config['plugins'] : [];
        return [
            'ok' => true,
            'enabled' => $this->runtime->isEnabled(),
            'safe_mode' => $this->runtime->isSafeMode(),
            'max_zip_mb' => (int) ($pluginCfg['max_zip_mb'] ?? 15),
            'max_uncompressed_mb' => (int) ($pluginCfg['max_uncompressed_mb'] ?? 50),
            'max_files' => (int) ($pluginCfg['max_files'] ?? 1500),
            'allow_url_install' => ($pluginCfg['allow_url_install'] ?? true) !== false,
            'allowed_zip_hosts' => is_array($pluginCfg['allowed_zip_hosts'] ?? null) ? $pluginCfg['allowed_zip_hosts'] : [],
            'block_high_risk_php' => ($pluginCfg['block_high_risk_php'] ?? true) !== false,
            'max_runtime_errors' => (int) ($pluginCfg['max_runtime_errors'] ?? 5),
            'supported_git_providers' => ['github.com', 'gitlab.com', 'bitbucket.org', 'codeberg.org'],
            'zip_extension_loaded' => class_exists(\ZipArchive::class),
            'sqlite_extension_loaded' => extension_loaded('pdo_sqlite'),
            'domain_scoping' => true,
            'signing' => [
                'algorithm' => 'Ed25519',
                'require_signature' => $this->signatures->isSignatureRequired(),
                'sodium_loaded' => PluginSignatureVerifier::isSodiumAvailable(),
                'trusted_keys' => $this->signatures->listTrustedKeyMetadata(),
            ],
            'credential_profiles' => $this->archives->listCredentialProfiles(),
            'registries' => $this->registries->getConfiguredRegistries(),
        ];
    }

    /**
     * @param array<string, mixed> $payload
     * @return array<string, mixed>
     */
    public function validateManifest(array $payload): array
    {
        $allowedKeys = ['manifest', 'manifest_json', 'php_code'];
        $unexpected = [];
        foreach (array_keys($payload) as $key) {
            $k = (string) $key;
            if (!in_array($k, $allowedKeys, true)) {
                $unexpected[] = $k;
            }
        }
        if (count($unexpected) > 0) {
            sort($unexpected, SORT_STRING);
            $hint = in_array('code', $unexpected, true)
                ? ' Use "php_code" instead of "code" so static PHP security scanning is never bypassed.'
                : '';
            throw new \InvalidArgumentException(sprintf(
                'Unexpected argument(s) for plugins.validate: %s. Allowed arguments: %s.%s',
                implode(', ', $unexpected),
                implode(', ', $allowedKeys),
                $hint
            ));
        }

        $raw = $payload['manifest'] ?? null;
        if ($raw === null && isset($payload['manifest_json']) && is_string($payload['manifest_json'])) {
            $decoded = json_decode($payload['manifest_json'], true);
            if (json_last_error() !== JSON_ERROR_NONE) {
                return [
                    'ok' => false,
                    'manifest_validation' => [
                        'ok' => false,
                        'errors' => ['Invalid JSON in manifest_json: ' . json_last_error_msg()],
                        'warnings' => [],
                        'normalized' => null,
                    ],
                ];
            }
            $raw = $decoded;
        }

        $validation = PluginManifestValidator::validate($raw);
        $result = [
            'ok' => $validation['ok'],
            'manifest_validation' => $validation,
        ];

        if (isset($payload['php_code']) && is_string($payload['php_code'])) {
            $scan = PluginSecurityScanner::scanFiles(['plugin.php' => $payload['php_code']]);
            $result['security_scan'] = $scan;
            if ($scan['blocked']) {
                $result['ok'] = false;
            }
        }

        return $result;
    }

    /**
     * @param array<string, mixed> $payload
     * @return array<string, mixed>
     */
    public function listPlugins(array $payload = []): array
    {
        $status = (string) ($payload['status'] ?? 'all');
        $search = (string) ($payload['search'] ?? '');
        $plugins = $this->store->listPlugins($status, $search);

        return [
            'ok' => true,
            'safe_mode' => $this->runtime->isSafeMode(),
            'count' => count($plugins),
            'plugins' => $plugins,
            'active_mcp_tools' => $this->runtime->listActiveMcpTools(),
        ];
    }

    /**
     * @return array<string, mixed>
     */
    public function getPlugin(string $slug): array
    {
        $plugin = $this->store->getPlugin(strtolower(trim($slug)));
        if ($plugin === null) {
            throw new \InvalidArgumentException(sprintf("Plugin '%s' is not installed.", $slug));
        }

        return [
            'ok' => true,
            'plugin' => $plugin,
            'events' => $this->store->listEvents($plugin['slug'], 25),
        ];
    }

    /**
     * @param array<string, mixed> $payload
     * @return array<string, mixed>
     */
    public function stageZipChunk(array $payload): array
    {
        return $this->archives->stageChunk(
            isset($payload['upload_id']) ? (string) $payload['upload_id'] : null,
            (int) ($payload['chunk_index'] ?? 0),
            (int) ($payload['total_chunks'] ?? 1),
            (string) ($payload['chunk_base64'] ?? ''),
            isset($payload['sha256']) ? (string) $payload['sha256'] : null
        );
    }

    /**
     * @param array<string, mixed> $payload
     * @return array<string, mixed>
     */
    public function fetchZipFromUrl(array $payload): array
    {
        $url = trim((string) ($payload['url'] ?? $payload['git_url'] ?? ''));
        $ref = trim((string) ($payload['ref'] ?? $payload['branch'] ?? ''));
        $subpath = trim((string) ($payload['subpath'] ?? ''));
        $sha256 = isset($payload['sha256']) ? trim((string) $payload['sha256']) : null;
        $credentialId = isset($payload['credential_id']) ? trim((string) $payload['credential_id']) : null;
        $signature = isset($payload['signature']) ? trim((string) $payload['signature']) : null;
        $signatureKeyId = isset($payload['signature_key_id']) ? trim((string) $payload['signature_key_id']) : null;

        $staged = $this->archives->fetchRemoteToStaging($url, $ref, $subpath, $sha256, $credentialId);
        $sigCheck = $this->signatures->verifyFile(
            $this->archives->getStagedZipPath((string) $staged['upload_id']),
            $signature,
            $signatureKeyId
        );
        $inspection = $this->archives->inspectStagedZip($staged['upload_id'], (string) $staged['subpath']);

        return array_merge($staged, [
            'signature_verification' => $sigCheck,
            'inspection' => $inspection,
        ]);
    }

    /**
     * @param array<string, mixed> $payload
     * @return array<string, mixed>
     */
    public function inspectZip(array $payload): array
    {
        $uploadId = trim((string) ($payload['upload_id'] ?? ''));
        $subpath = trim((string) ($payload['subpath'] ?? ''));
        return $this->archives->inspectStagedZip($uploadId, $subpath);
    }

    /**
     * Installs or upgrades a plugin from upload_id, zip_base64, url, or git_url.
     * Supports named server-side `credential_id` profiles and dual-mode Ed25519 `signature` verification.
     *
     * @param array<string, mixed> $payload
     * @return array<string, mixed>
     */
    public function installPlugin(array $payload, string $actor = 'admin'): array
    {
        $uploadId = trim((string) ($payload['upload_id'] ?? ''));
        $zipBase64 = isset($payload['zip_base64']) ? trim((string) $payload['zip_base64']) : '';
        $url = trim((string) ($payload['url'] ?? ''));
        $gitUrl = trim((string) ($payload['git_url'] ?? ''));
        $ref = trim((string) ($payload['ref'] ?? $payload['branch'] ?? ''));
        $subpath = trim((string) ($payload['subpath'] ?? ''));
        $expectedSha256 = isset($payload['sha256']) ? trim((string) $payload['sha256']) : null;
        $credentialId = isset($payload['credential_id']) ? trim((string) $payload['credential_id']) : null;
        $signature = isset($payload['signature']) ? trim((string) $payload['signature']) : null;
        $signatureKeyId = isset($payload['signature_key_id']) ? trim((string) $payload['signature_key_id']) : null;
        $activate = !empty($payload['activate']);
        $dryRun = !empty($payload['dry_run']);

        $sourceType = 'upload';
        $sourceUrl = '';
        $sourceRef = $ref;
        $resolvedSubpath = $subpath;
        $createdTempStage = false;

        if ($uploadId === '') {
            if ($zipBase64 !== '') {
                $staged = $this->archives->stageInlineBase64($zipBase64, $expectedSha256);
                $uploadId = (string) $staged['upload_id'];
                $createdTempStage = true;
            } elseif ($gitUrl !== '' || $url !== '') {
                $targetUrl = $gitUrl !== '' ? $gitUrl : $url;
                $staged = $this->archives->fetchRemoteToStaging($targetUrl, $ref, $subpath, $expectedSha256, $credentialId);
                $uploadId = (string) $staged['upload_id'];
                $sourceType = (string) $staged['source_type'];
                $sourceUrl = (string) $staged['original_url'];
                $sourceRef = (string) $staged['branch'];
                $resolvedSubpath = (string) $staged['subpath'];
                $createdTempStage = true;
            } else {
                throw new \InvalidArgumentException('Provide one of upload_id, zip_base64, url, or git_url.');
            }
        }

        try {
            $zipPath = $this->archives->getStagedZipPath($uploadId);
            $sigVerification = $this->signatures->verifyFile($zipPath, $signature, $signatureKeyId);

            $inspection = $this->archives->inspectStagedZip($uploadId, $resolvedSubpath);
            if (!$inspection['ok'] || !is_array($inspection['manifest'])) {
                $errs = $inspection['manifest_validation']['errors'] ?? ['Manifest validation failed.'];
                throw new \InvalidArgumentException('Plugin manifest validation failed: ' . implode(' ', $errs));
            }

            $pluginCfg = is_array($this->config['plugins'] ?? null) ? $this->config['plugins'] : [];
            $blockHighRisk = ($pluginCfg['block_high_risk_php'] ?? true) !== false;
            $scan = $inspection['security_scan'];

            if ($blockHighRisk && !empty($scan['blocked'])) {
                throw new \RuntimeException('Plugin archive blocked by static PHP security scanner (critical primitives detected).');
            }

            $manifest = $inspection['manifest'];
            $slug = (string) $manifest['slug'];
            $version = (string) $manifest['version'];

            if (version_compare(PHP_VERSION, (string) ($manifest['min_php'] ?? '8.1'), '<')) {
                throw new \RuntimeException(sprintf(
                    "Plugin '%s' requires PHP %s or newer (host runs %s).",
                    $slug,
                    (string) $manifest['min_php'],
                    PHP_VERSION
                ));
            }

            if ($dryRun) {
                return [
                    'ok' => true,
                    'dry_run' => true,
                    'slug' => $slug,
                    'version' => $version,
                    'source_type' => $sourceType,
                    'signature_verification' => $sigVerification,
                    'inspection' => $inspection,
                ];
            }

            $siteConfig = is_array($manifest['site'] ?? null) ? $manifest['site'] : null;
            $this->archives->extractStagedToVersionDir(
                $uploadId,
                $slug,
                $version,
                (string) $inspection['stripped_prefix'],
                $siteConfig
            );

            $existing = $this->store->getPlugin($slug);
            $previousVersion = ($existing !== null && $existing['active_version'] !== $version)
                ? (string) $existing['active_version']
                : ($existing['previous_version'] ?? null);

            $installedVersions = $existing !== null && is_array($existing['installed_versions'])
                ? $existing['installed_versions']
                : [];
            if (!in_array($version, $installedVersions, true)) {
                $installedVersions[] = $version;
            }

            $mergedSettings = PluginManifestValidator::sanitizeSettings(
                $manifest,
                $existing !== null && is_array($existing['settings']) ? $existing['settings'] : []
            );

            $record = [
                'slug' => $slug,
                'name' => (string) $manifest['name'],
                'active_version' => $version,
                'previous_version' => $previousVersion,
                'installed_versions' => $installedVersions,
                'enabled' => false,
                'source_type' => $sourceType,
                'source_url' => $sourceUrl,
                'source_ref' => $sourceRef,
                'source_subpath' => $resolvedSubpath,
                'sha256' => (string) $inspection['sha256'],
                'signature_status' => (string) $sigVerification['status'],
                'signature_key_id' => (string) ($sigVerification['key_id'] ?? ''),
                'domain_scope_mode' => $existing !== null ? (string) ($existing['domain_scope_mode'] ?? 'all') : 'all',
                'scoped_domains' => $existing !== null && is_array($existing['scoped_domains'] ?? null) ? $existing['scoped_domains'] : [],
                'manifest' => $manifest,
                'settings' => $mergedSettings,
                'scan_report' => $scan,
                'error_count' => 0,
                'last_error' => '',
                'installed_at' => $existing !== null ? (string) $existing['installed_at'] : gmdate('c'),
            ];

            $this->store->upsertPlugin($record);
            $this->store->appendEvent($slug, $existing !== null ? 'upgraded' : 'installed', $actor, [
                'version' => $version,
                'previous_version' => $previousVersion,
                'source_type' => $sourceType,
                'sha256' => (string) $inspection['sha256'],
                'signature_status' => (string) $sigVerification['status'],
                'signature_key_id' => (string) ($sigVerification['key_id'] ?? ''),
            ]);

            $this->runtime->reset();
            $this->runtime->emitLifecycleEvent('plugin.installed', [
                'slug' => $slug,
                'version' => $version,
                'upgraded' => $existing !== null,
            ]);
            if ($existing !== null && is_string($previousVersion) && $previousVersion !== '' && $previousVersion !== $version) {
                $this->runtime->emitUpgradedEvent($slug, $previousVersion, $version);
            }

            if ($activate) {
                return $this->enablePlugin($slug, $actor);
            }

            return [
                'ok' => true,
                'slug' => $slug,
                'version' => $version,
                'enabled' => false,
                'signature_verification' => $sigVerification,
                'plugin' => $this->store->getPlugin($slug),
                'security_scan' => $scan,
            ];
        } finally {
            if ($createdTempStage || !$dryRun) {
                $this->archives->deleteStagedUpload($uploadId);
            }
        }
    }

    /**
     * Verifies boot health and activates an installed plugin.
     *
     * @return array<string, mixed>
     */
    public function enablePlugin(string $slug, string $actor = 'admin'): array
    {
        $cleanSlug = strtolower(trim($slug));
        $plugin = $this->store->getPlugin($cleanSlug);
        if ($plugin === null) {
            throw new \InvalidArgumentException(sprintf("Plugin '%s' is not installed.", $cleanSlug));
        }

        // Verify plugin boots cleanly before marking enabled
        $ctx = $this->runtime->loadPluginRecord($plugin);

        $this->store->setEnabled($cleanSlug, true, true);
        $this->store->appendEvent($cleanSlug, 'enabled', $actor, [
            'version' => $plugin['active_version'],
            'hooks' => array_keys($ctx->getRegisteredHooks()),
            'routes' => count($ctx->getRegisteredRoutes()),
            'mcp_tools' => array_keys($ctx->getRegisteredMcpTools()),
        ]);

        $this->runtime->reset();
        $this->runtime->emitLifecycleEvent('plugin.enabled', [
            'slug' => $cleanSlug,
            'version' => $plugin['active_version'],
        ]);

        return [
            'ok' => true,
            'slug' => $cleanSlug,
            'enabled' => true,
            'plugin' => $this->store->getPlugin($cleanSlug),
        ];
    }

    /**
     * @return array<string, mixed>
     */
    public function disablePlugin(string $slug, string $actor = 'admin'): array
    {
        $cleanSlug = strtolower(trim($slug));
        $plugin = $this->store->getPlugin($cleanSlug);
        if ($plugin === null) {
            throw new \InvalidArgumentException(sprintf("Plugin '%s' is not installed.", $cleanSlug));
        }

        $this->store->setEnabled($cleanSlug, false, false);
        $this->store->appendEvent($cleanSlug, 'disabled', $actor, [
            'version' => $plugin['active_version'],
        ]);

        $this->runtime->reset();
        $this->runtime->emitLifecycleEvent('plugin.disabled', [
            'slug' => $cleanSlug,
            'version' => $plugin['active_version'],
        ]);

        return [
            'ok' => true,
            'slug' => $cleanSlug,
            'enabled' => false,
            'plugin' => $this->store->getPlugin($cleanSlug),
        ];
    }

    /**
     * @param array<string, mixed> $settings
     * @return array<string, mixed>
     */
    public function updateSettings(string $slug, array $settings, string $actor = 'admin'): array
    {
        $cleanSlug = strtolower(trim($slug));
        $plugin = $this->store->getPlugin($cleanSlug);
        if ($plugin === null) {
            throw new \InvalidArgumentException(sprintf("Plugin '%s' is not installed.", $cleanSlug));
        }

        $sanitized = PluginManifestValidator::sanitizeSettings($plugin['manifest'], $settings);
        $this->store->updateSettings($cleanSlug, $sanitized);
        $this->store->appendEvent($cleanSlug, 'settings_updated', $actor, [
            'keys' => array_keys($sanitized),
        ]);

        $this->runtime->reset();
        $this->runtime->emitLifecycleEvent('plugin.settings_updated', [
            'slug' => $cleanSlug,
            'keys' => array_keys($sanitized),
        ]);

        return [
            'ok' => true,
            'slug' => $cleanSlug,
            'settings' => $sanitized,
            'plugin' => $this->store->getPlugin($cleanSlug),
        ];
    }

    /**
     * Rolls back an installed plugin to its previous version directory on disk.
     *
     * @return array<string, mixed>
     */
    public function rollbackPlugin(string $slug, string $actor = 'admin'): array
    {
        $cleanSlug = strtolower(trim($slug));
        $plugin = $this->store->getPlugin($cleanSlug);
        if ($plugin === null) {
            throw new \InvalidArgumentException(sprintf("Plugin '%s' is not installed.", $cleanSlug));
        }

        $prev = $plugin['previous_version'];
        if (!is_string($prev) || $prev === '') {
            throw new \InvalidArgumentException(sprintf("Plugin '%s' has no previous version available for rollback.", $cleanSlug));
        }

        $prevDir = $this->archives->getInstalledVersionDir($cleanSlug, $prev);
        $manifestFile = $prevDir . '/plugin.json';
        if (!is_file($manifestFile)) {
            throw new \RuntimeException(sprintf("Previous version '%s' directory is missing on disk.", $prev));
        }

        $raw = json_decode((string) file_get_contents($manifestFile), true);
        $validation = PluginManifestValidator::validate($raw);
        if (!$validation['ok'] || !is_array($validation['normalized'])) {
            throw new \RuntimeException('Previous version manifest failed validation.');
        }

        $currentVersion = (string) $plugin['active_version'];
        $plugin['active_version'] = $prev;
        $plugin['previous_version'] = $currentVersion;
        $plugin['manifest'] = $validation['normalized'];
        $plugin['name'] = (string) $validation['normalized']['name'];
        $plugin['error_count'] = 0;
        $plugin['last_error'] = '';

        $this->store->upsertPlugin($plugin);
        $this->archives->invalidateOpcacheForDirectory($this->archives->getPluginRootDir($cleanSlug));
        $this->store->appendEvent($cleanSlug, 'rolled_back', $actor, [
            'from_version' => $currentVersion,
            'to_version' => $prev,
        ]);

        $this->runtime->reset();

        return [
            'ok' => true,
            'slug' => $cleanSlug,
            'from_version' => $currentVersion,
            'active_version' => $prev,
            'plugin' => $this->store->getPlugin($cleanSlug),
        ];
    }

    /**
     * @return array<string, mixed>
     */
    public function uninstallPlugin(string $slug, bool $purgeData = false, string $actor = 'admin'): array
    {
        $cleanSlug = strtolower(trim($slug));
        $plugin = $this->store->getPlugin($cleanSlug);
        if ($plugin === null) {
            throw new \InvalidArgumentException(sprintf("Plugin '%s' is not installed.", $cleanSlug));
        }

        $this->runtime->emitLifecycleEvent('plugin.uninstalled', [
            'slug' => $cleanSlug,
            'version' => $plugin['active_version'],
        ]);

        $this->store->deletePlugin($cleanSlug, $purgeData);
        $this->archives->removePluginFiles($cleanSlug);

        if ($purgeData && preg_match(PluginManifestValidator::SLUG_REGEX, $cleanSlug) === 1) {
            $storageRoot = defined('PAPIHOST_STORAGE_DIR')
                ? rtrim((string) PAPIHOST_STORAGE_DIR, '/\\')
                : dirname(__DIR__, 2) . '/storage';
            $dataDir = realpath($storageRoot . '/plugins/data');
            if ($dataDir !== false && is_dir($dataDir)) {
                foreach (['.sqlite', '.sqlite-wal', '.sqlite-shm', '.sqlite-journal'] as $suffix) {
                    $dbFile = $dataDir . DIRECTORY_SEPARATOR . $cleanSlug . $suffix;
                    if (is_file($dbFile) && !is_link($dbFile)) {
                        @unlink($dbFile);
                    }
                }
            }
        }

        $this->store->appendEvent($cleanSlug, 'uninstalled', $actor, [
            'version' => $plugin['active_version'],
            'purge_data' => $purgeData,
        ]);

        $this->runtime->reset();

        return [
            'ok' => true,
            'slug' => $cleanSlug,
            'uninstalled' => true,
            'purged_data' => $purgeData,
        ];
    }

    /**
     * @param array<string, mixed> $payload
     * @return array<string, mixed>
     */
    public function listEvents(array $payload = []): array
    {
        $slug = isset($payload['slug']) ? (string) $payload['slug'] : null;
        $limit = (int) ($payload['limit'] ?? 50);
        $events = $this->store->listEvents($slug, $limit);

        return [
            'ok' => true,
            'count' => count($events),
            'events' => $events,
        ];
    }

    /**
     * Runs a non-destructive diagnostic boot test on an installed plugin.
     *
     * @return array<string, mixed>
     */
    public function testPlugin(string $slug): array
    {
        $cleanSlug = strtolower(trim($slug));
        $plugin = $this->store->getPlugin($cleanSlug);
        if ($plugin === null) {
            throw new \InvalidArgumentException(sprintf("Plugin '%s' is not installed.", $cleanSlug));
        }

        $start = microtime(true);
        $ctx = $this->runtime->loadPluginRecord($plugin);
        $elapsedMs = round((microtime(true) - $start) * 1000, 2);

        $routes = array_map(
            static fn(array $r): array => [
                'method' => $r['method'],
                'path' => '/_plugins/' . $cleanSlug . $r['path'],
                'public' => $r['public'],
            ],
            $ctx->getRegisteredRoutes()
        );

        $mcpTools = array_values(array_map(
            static fn(array $t): array => [
                'name' => $t['name'],
                'description' => $t['description'],
                'read_only' => $t['read_only'],
            ],
            $ctx->getRegisteredMcpTools()
        ));

        return [
            'ok' => true,
            'slug' => $cleanSlug,
            'version' => $plugin['active_version'],
            'enabled' => $plugin['enabled'],
            'boot_ms' => $elapsedMs,
            'hooks' => array_keys($ctx->getRegisteredHooks()),
            'routes' => $routes,
            'mcp_tools' => $mcpTools,
        ];
    }

    /**
     * Configures host-wide vs allowlisted domain scope and/or per-domain enablement & settings overrides.
     *
     * @param array<string, mixed> $payload
     * @return array<string, mixed>
     */
    public function setDomainScope(array $payload, string $actor = 'admin'): array
    {
        $cleanSlug = strtolower(trim((string) ($payload['slug'] ?? '')));
        $plugin = $this->store->getPlugin($cleanSlug);
        if ($plugin === null) {
            throw new \InvalidArgumentException(sprintf("Plugin '%s' is not installed.", $cleanSlug));
        }

        if (isset($payload['domain_scope_mode']) || isset($payload['scoped_domains'])) {
            $mode = isset($payload['domain_scope_mode'])
                ? ((string) $payload['domain_scope_mode'] === 'allowlist' ? 'allowlist' : 'all')
                : (string) ($plugin['domain_scope_mode'] ?? 'all');
            $domains = is_array($payload['scoped_domains'] ?? null)
                ? array_values(array_map('strval', $payload['scoped_domains']))
                : (is_array($plugin['scoped_domains'] ?? null) ? $plugin['scoped_domains'] : []);
            $this->store->updateDomainScope($cleanSlug, $mode, $domains);
        }

        $targetDomain = isset($payload['domain']) ? PluginStore::normalizeDomain($payload['domain']) : '';
        if (isset($payload['domain']) && trim((string) $payload['domain']) !== '' && $targetDomain === '') {
            throw new \InvalidArgumentException('Invalid domain hostname.');
        }

        if ($targetDomain !== '') {
            if (!empty($payload['remove'])) {
                $this->store->deleteDomainOverride($cleanSlug, $targetDomain);
            } else {
                $existingOverrides = is_array($plugin['domain_overrides'] ?? null) ? $plugin['domain_overrides'] : [];
                $existingOv = is_array($existingOverrides[$targetDomain] ?? null) ? $existingOverrides[$targetDomain] : null;

                $ovEnabled = array_key_exists('enabled', $payload)
                    ? ($payload['enabled'] === null ? null : (bool) $payload['enabled'])
                    : ($existingOv !== null ? $existingOv['enabled'] : null);

                $rawSettings = is_array($payload['settings'] ?? null)
                    ? $payload['settings']
                    : ($existingOv !== null && is_array($existingOv['settings']) ? $existingOv['settings'] : []);

                // Sanitize only the keys actually overridden for this domain against the plugin schema
                $sanitizedFull = PluginManifestValidator::sanitizeSettings($plugin['manifest'], $rawSettings);
                $sanitizedPartial = [];
                foreach (array_keys($rawSettings) as $k) {
                    if (array_key_exists($k, $sanitizedFull)) {
                        $sanitizedPartial[$k] = $sanitizedFull[$k];
                    }
                }

                $this->store->upsertDomainOverride($cleanSlug, $targetDomain, $ovEnabled, $sanitizedPartial);
            }
        }

        $this->store->appendEvent($cleanSlug, 'domain_scope_updated', $actor, [
            'domain' => $targetDomain !== '' ? $targetDomain : null,
            'remove' => !empty($payload['remove']),
            'domain_scope_mode' => $payload['domain_scope_mode'] ?? null,
        ]);

        $this->runtime->reset();

        return [
            'ok' => true,
            'slug' => $cleanSlug,
            'plugin' => $this->store->getPlugin($cleanSlug),
        ];
    }

    /**
     * @param array<string, mixed> $payload
     * @return array<string, mixed>
     */
    public function listRegistry(array $payload = []): array
    {
        return $this->registries->listCatalog($payload);
    }

    /**
     * @param array<string, mixed> $payload
     * @return array<string, mixed>
     */
    public function checkUpdates(array $payload = []): array
    {
        return $this->registries->checkUpdates($payload);
    }

    /**
     * One-shot Site App ZIP deployment: validates & installs a plugin ZIP with a `site` block,
     * optionally activates it (default true), scopes it safely to the target domain when new,
     * creates a pre-upgrade SQLite snapshot if upgrading an existing domain binding, and binds
     * the domain in `mode = "plugin_site"`.
     *
     * @param array<string, mixed> $payload
     * @return array<string, mixed>
     */
    public function deploySiteAppToDomain(
        array $payload,
        \PapiHost\Domains\DomainManager $domains,
        string $actor = 'admin'
    ): array {
        $rawHost = trim((string) ($payload['host'] ?? ''));
        if ($rawHost === '') {
            throw new \InvalidArgumentException('host is required to deploy a Site App plugin ZIP.');
        }

        $activate = array_key_exists('activate', $payload) ? (bool) $payload['activate'] : true;
        $dryRun = !empty($payload['dry_run']);

        // Run standard hardened install pipeline (staged upload_id, zip_base64, url, or git_url)
        $installPayload = $payload;
        $installPayload['activate'] = false; // enable after verifying `site` block
        $installed = $this->installPlugin($installPayload, $actor);

        if ($dryRun) {
            $manifest = is_array($installed['inspection']['manifest'] ?? null) ? $installed['inspection']['manifest'] : null;
            if (!is_array($manifest['site'] ?? null)) {
                throw new \InvalidArgumentException('Archive is a standard plugin without a "site" block in plugin.json; add "site": { "docroot": "site", ... } to deploy as a Site App.');
            }
            return array_merge($installed, ['host' => strtolower($rawHost), 'mode' => 'plugin_site']);
        }

        $slug = (string) ($installed['slug'] ?? '');
        $version = (string) ($installed['version'] ?? '');
        $plugin = $this->store->getPlugin($slug);
        if ($plugin === null) {
            throw new \RuntimeException('Installed Site App plugin could not be reloaded.');
        }
        $manifest = is_array($plugin['manifest'] ?? null) ? $plugin['manifest'] : [];
        $siteCfg = is_array($manifest['site'] ?? null) ? $manifest['site'] : null;
        if ($siteCfg === null) {
            throw new \InvalidArgumentException(
                sprintf("Plugin '%s@%s' does not declare a 'site' block in plugin.json and cannot be bound as a plugin_site.", $slug, $version)
            );
        }

        // Default new bespoke Site App plugins to allowlist scope for this host so hooks don't leak globally
        $cleanHost = PluginStore::normalizeDomain($rawHost);
        $wasFresh = empty($plugin['previous_version']) && count($plugin['installed_versions'] ?? []) <= 1;
        if ($wasFresh && $cleanHost !== '') {
            $this->store->updateDomainScope($slug, 'allowlist', [$cleanHost]);
        } elseif (($plugin['domain_scope_mode'] ?? 'all') === 'allowlist' && $cleanHost !== '') {
            $scoped = is_array($plugin['scoped_domains'] ?? null) ? $plugin['scoped_domains'] : [];
            if (!in_array($cleanHost, $scoped, true)) {
                $scoped[] = $cleanHost;
                $this->store->updateDomainScope($slug, 'allowlist', $scoped);
            }
        }

        if ($activate) {
            $this->enablePlugin($slug, $actor);
        }

        $bindInput = array_merge($payload, [
            'host' => $rawHost,
            'plugin_slug' => $slug,
            'plugin_version' => $version,
        ]);
        $bound = $domains->bindPluginSite($bindInput, $this, $actor);

        if (!empty($bound['previous_version']) && $bound['previous_version'] !== $version && $cleanHost !== '') {
            $this->runtime->emitUpgradedEvent($slug, (string) $bound['previous_version'], $version, [$cleanHost]);
        }

        return [
            'ok' => true,
            'host' => $bound['domain']['host'] ?? $cleanHost,
            'mode' => 'plugin_site',
            'slug' => $slug,
            'version' => $version,
            'previous_version' => $bound['previous_version'] ?? null,
            'enabled' => $activate,
            'sqlite_snapshot' => $bound['sqlite_snapshot'] ?? null,
            'signature_verification' => $installed['signature_verification'] ?? null,
            'security_scan' => $installed['security_scan'] ?? null,
            'plugin' => $this->store->getPlugin($slug),
            'domain' => $bound['domain'] ?? null,
            'purged_cache_files' => $bound['purged_cache_files'] ?? 0,
            'compiled_hosts' => $bound['compiled_hosts'] ?? 0,
        ];
    }
}
