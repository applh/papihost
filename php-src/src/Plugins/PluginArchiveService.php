<?php
declare(strict_types=1);

namespace PapiHost\Plugins;

use PapiHost\Domains\ProxySecurityGuard;

/**
 * Handles plugin ZIP staging, SSRF-hardened URL & Git repository downloads,
 * Zip Slip / symlink / Zip Bomb inspection, single Git-root stripping,
 * atomic versioned extraction outside public/, and OPcache invalidation.
 */
final class PluginArchiveService
{
    private readonly string $storageDir;
    private readonly string $stagingDir;
    private readonly string $installedDir;
    private readonly int $maxZipBytes;
    private readonly int $maxUncompressedBytes;
    private readonly int $maxFiles;
    private readonly bool $allowUrlInstall;
    /** @var string[] */
    private readonly array $allowedZipHosts;
    /** @var array<string, array{id: string, provider: string, token: string, username: string, allowed_hosts: string[]}> */
    private readonly array $gitCredentials;

    /**
     * @param array<string, mixed> $config
     */
    public function __construct(array $config)
    {
        $pluginCfg = is_array($config['plugins'] ?? null) ? $config['plugins'] : [];
        $baseStorage = rtrim((string) ($pluginCfg['storage_dir'] ?? (dirname(__DIR__, 2) . '/storage/plugins')), '/\\');

        $this->storageDir = $baseStorage;
        $this->stagingDir = $baseStorage . '/_staging';
        $this->installedDir = $baseStorage . '/installed';
        $this->maxZipBytes = max(1, (int) ($pluginCfg['max_zip_mb'] ?? 15)) * 1024 * 1024;
        $this->maxUncompressedBytes = max(1, (int) ($pluginCfg['max_uncompressed_mb'] ?? 50)) * 1024 * 1024;
        $this->maxFiles = max(10, (int) ($pluginCfg['max_files'] ?? 1500));
        $this->allowUrlInstall = ($pluginCfg['allow_url_install'] ?? true) !== false;
        $rawAllowed = is_array($pluginCfg['allowed_zip_hosts'] ?? null) ? $pluginCfg['allowed_zip_hosts'] : [];
        $this->allowedZipHosts = array_values(array_filter(array_map(
            static fn($h): string => strtolower(trim((string) $h)),
            $rawAllowed
        ), static fn(string $h): bool => $h !== ''));

        $rawCreds = is_array($pluginCfg['git_credentials'] ?? null) ? $pluginCfg['git_credentials'] : [];
        $parsedCreds = [];
        foreach ($rawCreds as $credId => $entry) {
            $cleanId = trim((string) $credId);
            if (!is_array($entry) || preg_match('/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/', $cleanId) !== 1) {
                continue;
            }
            $provider = strtolower(trim((string) ($entry['provider'] ?? 'bearer')));
            $token = trim((string) ($entry['token'] ?? ''));
            $username = trim((string) ($entry['username'] ?? ''));
            $hostsRaw = is_array($entry['allowed_hosts'] ?? null) ? $entry['allowed_hosts'] : self::defaultHostsForProvider($provider);
            $hosts = array_values(array_filter(array_map(
                static fn($h): string => strtolower(trim((string) $h)),
                $hostsRaw
            ), static fn(string $h): bool => $h !== ''));
            $parsedCreds[$cleanId] = [
                'id' => $cleanId,
                'provider' => $provider,
                'token' => $token,
                'username' => $username,
                'allowed_hosts' => $hosts,
            ];
        }
        $this->gitCredentials = $parsedCreds;
    }

    /**
     * Returns public metadata for configured server-side Git credential profiles (never exposes tokens).
     *
     * @return array<int, array{id: string, provider: string, allowed_hosts: string[], configured: bool}>
     */
    public function listCredentialProfiles(): array
    {
        $out = [];
        foreach ($this->gitCredentials as $cred) {
            $out[] = [
                'id' => $cred['id'],
                'provider' => $cred['provider'],
                'allowed_hosts' => $cred['allowed_hosts'],
                'configured' => $cred['token'] !== '',
            ];
        }
        return $out;
    }

    public function getStagedZipPath(string $uploadId): string
    {
        $id = $this->validateUploadId($uploadId);
        $path = $this->stagingPathFor($id);
        if (!is_file($path)) {
            throw new \InvalidArgumentException('Staged plugin upload_id not found or expired.');
        }
        return $path;
    }

    public function getInstalledVersionDir(string $slug, string $version): string
    {
        $this->assertSafeSlug($slug);
        $this->assertSafeVersion($version);
        return $this->installedDir . '/' . $slug . '/' . $version;
    }

    public function getInstalledSiteZipPath(string $slug, string $version): string
    {
        return $this->getInstalledVersionDir($slug, $version) . '/site.zip';
    }

    public function getPluginRootDir(string $slug): string
    {
        $this->assertSafeSlug($slug);
        return $this->installedDir . '/' . $slug;
    }

    /**
     * Stages a sequential base64 ZIP chunk under storage/plugins/_staging/pzip_<16hex>.zip.
     *
     * @return array<string, mixed>
     */
    public function stageChunk(
        ?string $uploadId,
        int $chunkIndex,
        int $totalChunks,
        string $chunkBase64,
        ?string $expectedSha256 = null
    ): array {
        $this->ensureDirs();
        $this->cleanupStaleStaging();

        if ($totalChunks < 1 || $totalChunks > 200) {
            throw new \InvalidArgumentException('total_chunks must be between 1 and 200.');
        }
        if ($chunkIndex < 0 || $chunkIndex >= $totalChunks) {
            throw new \InvalidArgumentException('chunk_index is out of bounds.');
        }

        $decoded = base64_decode($chunkBase64, true);
        if (!is_string($decoded)) {
            throw new \InvalidArgumentException('Invalid base64 chunk payload.');
        }

        if ($chunkIndex === 0) {
            $id = 'pzip_' . bin2hex(random_bytes(8));
            $path = $this->stagingPathFor($id);
            if (strlen($decoded) > $this->maxZipBytes) {
                throw new \InvalidArgumentException(sprintf('Plugin ZIP exceeds maximum size of %d MB.', (int) ($this->maxZipBytes / 1048576)));
            }
            if (@file_put_contents($path, $decoded, LOCK_EX) === false) {
                throw new \RuntimeException('Failed to initialize staged plugin ZIP.');
            }
            @chmod($path, 0640);
        } else {
            $id = $this->validateUploadId((string) $uploadId);
            $path = $this->stagingPathFor($id);
            if (!is_file($path)) {
                throw new \InvalidArgumentException('Staged upload_id not found or expired.');
            }
            $currentSize = (int) (@filesize($path) ?: 0);
            if ($currentSize + strlen($decoded) > $this->maxZipBytes) {
                @unlink($path);
                throw new \InvalidArgumentException(sprintf('Plugin ZIP exceeds maximum size of %d MB.', (int) ($this->maxZipBytes / 1048576)));
            }
            if (@file_put_contents($path, $decoded, FILE_APPEND | LOCK_EX) === false) {
                throw new \RuntimeException('Failed to append chunk to staged plugin ZIP.');
            }
        }

        $isComplete = ($chunkIndex + 1) === $totalChunks;
        $size = (int) (@filesize($path) ?: 0);
        $sha256 = $isComplete ? hash_file('sha256', $path) : '';

        if ($isComplete && $expectedSha256 !== null && trim($expectedSha256) !== '') {
            $expected = strtolower(trim($expectedSha256));
            if (!is_string($sha256) || !hash_equals($expected, strtolower($sha256))) {
                @unlink($path);
                throw new \InvalidArgumentException('Uploaded plugin ZIP SHA-256 checksum mismatch.');
            }
        }

        return [
            'ok' => true,
            'upload_id' => $id,
            'chunk_index' => $chunkIndex,
            'total_chunks' => $totalChunks,
            'complete' => $isComplete,
            'bytes' => $size,
            'sha256' => is_string($sha256) ? $sha256 : '',
        ];
    }

    /**
     * Stages a complete inline base64 ZIP string in one call.
     */
    public function stageInlineBase64(string $zipBase64, ?string $expectedSha256 = null): array
    {
        return $this->stageChunk(null, 0, 1, $zipBase64, $expectedSha256);
    }

    /**
     * Resolves a direct HTTPS .zip URL or Git repository URL (GitHub, GitLab, Bitbucket, Codeberg)
     * into candidate archive download URLs and optional inferred branch & monorepo subpath.
     *
     * @return array{
     *     source_type: string,
     *     provider: string,
     *     original_url: string,
     *     candidate_urls: string[],
     *     branch: string,
     *     subpath: string
     * }
     */
    public static function resolveRemotePluginUrl(string $rawUrl, string $branch = '', string $subpath = ''): array
    {
        $trimmed = trim($rawUrl);
        if ($trimmed === '') {
            throw new \InvalidArgumentException('Remote plugin URL is required.');
        }

        $validated = ProxySecurityGuard::validateTargetUrlSyntax($trimmed);
        if ($validated['scheme'] !== 'https') {
            throw new \InvalidArgumentException('Remote plugin URLs must use https://.');
        }
        if ($validated['port'] !== 443) {
            throw new \InvalidArgumentException(sprintf('Port %d is not permitted for remote plugin downloads.', $validated['port']));
        }

        $host = strtolower($validated['host']);
        $path = trim($validated['path'], '/');
        $cleanBranch = trim($branch);
        $cleanSubpath = trim(str_replace('\\', '/', $subpath), '/');
        if (str_contains($cleanSubpath, '..')) {
            throw new \InvalidArgumentException('Invalid plugin subpath.');
        }

        $lowerPath = strtolower($path);
        $isDirectZip = str_ends_with($lowerPath, '.zip')
            || $host === 'codeload.github.com'
            || str_contains($lowerPath, '/archive/')
            || str_contains($lowerPath, '/releases/download/');

        if ($isDirectZip) {
            $isGitHost = str_contains($host, 'github')
                || str_contains($host, 'gitlab')
                || str_contains($host, 'bitbucket')
                || str_contains($host, 'codeberg');
            return [
                'source_type' => $isGitHost ? 'git' : 'url',
                'provider' => $host,
                'original_url' => $trimmed,
                'candidate_urls' => [$trimmed],
                'branch' => $cleanBranch,
                'subpath' => $cleanSubpath,
            ];
        }

        $segments = $path !== '' ? explode('/', $path) : [];

        if ($host === 'github.com' || $host === 'www.github.com') {
            if (count($segments) < 2) {
                throw new \InvalidArgumentException('GitHub URL must include owner and repository name.');
            }
            $owner = $segments[0];
            $repo = preg_replace('/\.git$/i', '', $segments[1]) ?? $segments[1];
            $inferredBranch = $cleanBranch;
            $inferredSubpath = $cleanSubpath;

            if (count($segments) >= 4 && $segments[2] === 'tree') {
                if ($inferredBranch === '') {
                    $inferredBranch = $segments[3];
                }
                if ($inferredSubpath === '' && count($segments) > 4) {
                    $inferredSubpath = implode('/', array_slice($segments, 4));
                }
            }

            $candidates = $inferredBranch !== ''
                ? [
                    sprintf('https://codeload.github.com/%s/%s/zip/refs/heads/%s', rawurlencode($owner), rawurlencode($repo), rawurlencode($inferredBranch)),
                    sprintf('https://codeload.github.com/%s/%s/zip/refs/tags/%s', rawurlencode($owner), rawurlencode($repo), rawurlencode($inferredBranch)),
                ]
                : [
                    sprintf('https://codeload.github.com/%s/%s/zip/refs/heads/main', rawurlencode($owner), rawurlencode($repo)),
                    sprintf('https://codeload.github.com/%s/%s/zip/refs/heads/master', rawurlencode($owner), rawurlencode($repo)),
                ];

            return [
                'source_type' => 'git',
                'provider' => 'github',
                'original_url' => $trimmed,
                'candidate_urls' => $candidates,
                'branch' => $inferredBranch !== '' ? $inferredBranch : 'main',
                'subpath' => $inferredSubpath,
            ];
        }

        if ($host === 'gitlab.com' || $host === 'www.gitlab.com') {
            $dashIdx = array_search('-', $segments, true);
            $repoSegs = $dashIdx !== false ? array_slice($segments, 0, (int) $dashIdx) : $segments;
            if (count($repoSegs) < 2) {
                throw new \InvalidArgumentException('GitLab URL must include namespace and repository name.');
            }
            $lastIdx = count($repoSegs) - 1;
            $repoSegs[$lastIdx] = preg_replace('/\.git$/i', '', $repoSegs[$lastIdx]) ?? $repoSegs[$lastIdx];
            $repoName = $repoSegs[$lastIdx];
            $repoPath = implode('/', array_map('rawurlencode', $repoSegs));

            $inferredBranch = $cleanBranch;
            $inferredSubpath = $cleanSubpath;
            if ($dashIdx !== false && ($segments[$dashIdx + 1] ?? '') === 'tree' && isset($segments[$dashIdx + 2])) {
                if ($inferredBranch === '') {
                    $inferredBranch = $segments[$dashIdx + 2];
                }
                if ($inferredSubpath === '' && count($segments) > $dashIdx + 3) {
                    $inferredSubpath = implode('/', array_slice($segments, $dashIdx + 3));
                }
            }

            $refs = $inferredBranch !== '' ? [$inferredBranch] : ['main', 'master'];
            $candidates = array_map(
                static fn(string $ref): string => sprintf(
                    'https://gitlab.com/%s/-/archive/%s/%s-%s.zip',
                    $repoPath,
                    rawurlencode($ref),
                    rawurlencode($repoName),
                    rawurlencode($ref)
                ),
                $refs
            );

            return [
                'source_type' => 'git',
                'provider' => 'gitlab',
                'original_url' => $trimmed,
                'candidate_urls' => $candidates,
                'branch' => $inferredBranch !== '' ? $inferredBranch : 'main',
                'subpath' => $inferredSubpath,
            ];
        }

        if ($host === 'bitbucket.org' || $host === 'www.bitbucket.org') {
            if (count($segments) < 2) {
                throw new \InvalidArgumentException('Bitbucket URL must include workspace and repository name.');
            }
            $owner = $segments[0];
            $repo = preg_replace('/\.git$/i', '', $segments[1]) ?? $segments[1];
            $inferredBranch = $cleanBranch;
            $inferredSubpath = $cleanSubpath;
            if (count($segments) >= 4 && $segments[2] === 'src') {
                if ($inferredBranch === '') {
                    $inferredBranch = $segments[3];
                }
                if ($inferredSubpath === '' && count($segments) > 4) {
                    $inferredSubpath = implode('/', array_slice($segments, 4));
                }
            }
            $refs = $inferredBranch !== '' ? [$inferredBranch] : ['main', 'master'];
            $candidates = array_map(
                static fn(string $ref): string => sprintf(
                    'https://bitbucket.org/%s/%s/get/%s.zip',
                    rawurlencode($owner),
                    rawurlencode($repo),
                    rawurlencode($ref)
                ),
                $refs
            );

            return [
                'source_type' => 'git',
                'provider' => 'bitbucket',
                'original_url' => $trimmed,
                'candidate_urls' => $candidates,
                'branch' => $inferredBranch !== '' ? $inferredBranch : 'main',
                'subpath' => $inferredSubpath,
            ];
        }

        if ($host === 'codeberg.org') {
            if (count($segments) < 2) {
                throw new \InvalidArgumentException('Codeberg URL must include owner and repository name.');
            }
            $owner = $segments[0];
            $repo = preg_replace('/\.git$/i', '', $segments[1]) ?? $segments[1];
            $refs = $cleanBranch !== '' ? [$cleanBranch] : ['main', 'master'];
            $candidates = array_map(
                static fn(string $ref): string => sprintf(
                    'https://codeberg.org/%s/%s/archive/%s.zip',
                    rawurlencode($owner),
                    rawurlencode($repo),
                    rawurlencode($ref)
                ),
                $refs
            );
            return [
                'source_type' => 'git',
                'provider' => 'codeberg',
                'original_url' => $trimmed,
                'candidate_urls' => $candidates,
                'branch' => $cleanBranch !== '' ? $cleanBranch : 'main',
                'subpath' => $cleanSubpath,
            ];
        }

        return [
            'source_type' => 'url',
            'provider' => $host,
            'original_url' => $trimmed,
            'candidate_urls' => [$trimmed],
            'branch' => $cleanBranch,
            'subpath' => $cleanSubpath,
        ];
    }

    /**
     * Downloads a plugin ZIP from a direct HTTPS .zip URL or Git repo into private staging
     * using IP-pinned SSRF-validated cURL streaming with manual redirect validation.
     *
     * @return array<string, mixed>
     */
    public function fetchRemoteToStaging(
        string $rawUrl,
        string $branch = '',
        string $subpath = '',
        ?string $expectedSha256 = null,
        ?string $credentialId = null
    ): array {
        if (!$this->allowUrlInstall) {
            throw new \RuntimeException('Remote URL / Git plugin installs are disabled on this host (plugins.allow_url_install = false).');
        }
        if (!function_exists('curl_init')) {
            throw new \RuntimeException('PHP cURL extension is required for remote plugin downloads.');
        }

        $credential = $this->resolveCredentialProfile($credentialId);

        $this->ensureDirs();
        $this->cleanupStaleStaging();

        $resolved = self::resolveRemotePluginUrl($rawUrl, $branch, $subpath);
        $lastError = 'Download failed.';

        foreach ($resolved['candidate_urls'] as $candidateUrl) {
            $id = 'pzip_' . bin2hex(random_bytes(8));
            $destPath = $this->stagingPathFor($id);
            try {
                $finalUrl = $this->downloadHardenedHttps($candidateUrl, $destPath, $credential);
                $bytes = (int) (@filesize($destPath) ?: 0);
                if ($bytes < 22) {
                    @unlink($destPath);
                    $lastError = 'Downloaded file is not a valid ZIP archive.';
                    continue;
                }
                $sha256 = (string) hash_file('sha256', $destPath);
                if ($expectedSha256 !== null && trim($expectedSha256) !== '') {
                    if (!hash_equals(strtolower(trim($expectedSha256)), strtolower($sha256))) {
                        @unlink($destPath);
                        throw new \InvalidArgumentException('Downloaded plugin ZIP SHA-256 checksum mismatch.');
                    }
                }

                return [
                    'ok' => true,
                    'upload_id' => $id,
                    'source_type' => $resolved['source_type'],
                    'provider' => $resolved['provider'],
                    'original_url' => $resolved['original_url'],
                    'downloaded_url' => $finalUrl,
                    'branch' => $resolved['branch'],
                    'subpath' => $resolved['subpath'],
                    'credential_id' => $credential !== null ? $credential['id'] : null,
                    'bytes' => $bytes,
                    'sha256' => $sha256,
                ];
            } catch (\InvalidArgumentException $e) {
                @unlink($destPath);
                throw $e;
            } catch (\Throwable $e) {
                @unlink($destPath);
                $lastError = $e->getMessage();
            }
        }

        throw new \RuntimeException('Failed to fetch remote plugin archive: ' . $lastError);
    }

    /**
     * Inspects a staged plugin ZIP: checks Zip Slip, symlinks, Zip Bomb limits,
     * auto-strips single Git root folder + optional subpath, validates plugin.json v1.0,
     * and runs static PHP token scanning on every .php file inside.
     *
     * @return array<string, mixed>
     */
    public function inspectStagedZip(string $uploadId, string $subpath = ''): array
    {
        $id = $this->validateUploadId($uploadId);
        $zipPath = $this->stagingPathFor($id);
        if (!is_file($zipPath)) {
            throw new \InvalidArgumentException('Staged plugin upload_id not found or expired.');
        }

        return $this->inspectZipFile($zipPath, $subpath);
    }

    /**
     * @return array<string, mixed>
     */
    public function inspectZipFile(string $zipPath, string $subpath = ''): array
    {
        if (!class_exists(\ZipArchive::class)) {
            throw new \RuntimeException('PHP ZipArchive extension is required for plugin ZIP inspection.');
        }

        $zip = new \ZipArchive();
        if ($zip->open($zipPath) !== true) {
            throw new \InvalidArgumentException('Unable to open plugin ZIP archive.');
        }

        try {
            $numFiles = $zip->numFiles;
            if ($numFiles === 0) {
                throw new \InvalidArgumentException('Plugin ZIP archive is empty.');
            }
            if ($numFiles > $this->maxFiles) {
                throw new \InvalidArgumentException(sprintf('Plugin ZIP exceeds maximum file count (%d).', $this->maxFiles));
            }

            $entries = [];
            $totalUncompressed = 0;

            for ($i = 0; $i < $numFiles; $i++) {
                $stat = $zip->statIndex($i);
                if (!is_array($stat)) {
                    continue;
                }
                $rawName = str_replace('\\', '/', (string) ($stat['name'] ?? ''));
                if ($rawName === '' || str_ends_with($rawName, '/')) {
                    continue;
                }
                if (str_starts_with($rawName, '__MACOSX/') || basename($rawName) === '.DS_Store') {
                    continue;
                }

                // Reject Zip Slip path traversal and absolute paths
                if (str_starts_with($rawName, '/') || preg_match('#(?:^|/)\.\.(?:/|$)#', $rawName) === 1 || str_contains($rawName, "\0")) {
                    throw new \InvalidArgumentException(sprintf("Unsafe path '%s' detected in plugin ZIP (Zip Slip rejected).", $rawName));
                }

                // Reject symbolic links (POSIX external attributes 0120000)
                $opsys = 0;
                $attr = 0;
                if ($zip->getExternalAttributesIndex($i, $opsys, $attr) && $opsys === \ZipArchive::OPSYS_UNIX) {
                    $mode = ($attr >> 16) & 0170000;
                    if ($mode === 0120000) {
                        throw new \InvalidArgumentException(sprintf("Symbolic link '%s' is not permitted in plugin ZIP archives.", $rawName));
                    }
                }

                $uncompSize = (int) ($stat['size'] ?? 0);
                $totalUncompressed += max(0, $uncompSize);
                if ($totalUncompressed > $this->maxUncompressedBytes) {
                    throw new \InvalidArgumentException(sprintf(
                        'Plugin ZIP uncompressed size exceeds safety cap of %d MB (Zip Bomb guard).',
                        (int) ($this->maxUncompressedBytes / 1048576)
                    ));
                }

                $entries[] = [
                    'index' => $i,
                    'raw_path' => $rawName,
                    'size' => $uncompSize,
                ];
            }

            if ($entries === []) {
                throw new \InvalidArgumentException('Plugin ZIP contains no extractable files.');
            }

            // Detect common single top-level directory (typical of GitHub/GitLab archives)
            $rootPrefix = $this->detectSingleRootPrefix(array_column($entries, 'raw_path'));
            $cleanSubpath = trim(str_replace('\\', '/', $subpath), '/');
            if (str_contains($cleanSubpath, '..')) {
                throw new \InvalidArgumentException('Invalid plugin subpath.');
            }

            $stripPrefix = $rootPrefix;
            if ($cleanSubpath !== '') {
                $stripPrefix .= $cleanSubpath . '/';
            }

            $mappedFiles = [];
            foreach ($entries as $entry) {
                $rel = $entry['raw_path'];
                if ($stripPrefix !== '') {
                    if (!str_starts_with($rel, $stripPrefix)) {
                        continue;
                    }
                    $rel = substr($rel, strlen($stripPrefix));
                }
                if ($rel === '' || str_starts_with($rel, '/') || str_contains($rel, '..')) {
                    continue;
                }
                $mappedFiles[$rel] = $entry['index'];
            }

            if (!isset($mappedFiles['plugin.json'])) {
                throw new \InvalidArgumentException(
                    $cleanSubpath !== ''
                        ? sprintf("plugin.json was not found inside subpath '%s'.", $cleanSubpath)
                        : 'Archive does not contain a root plugin.json manifest.'
                );
            }

            $rawManifestStr = $zip->getFromIndex($mappedFiles['plugin.json']);
            if (!is_string($rawManifestStr)) {
                throw new \InvalidArgumentException('Failed to read plugin.json from archive.');
            }

            $decodedManifest = json_decode($rawManifestStr, true);
            if (json_last_error() !== JSON_ERROR_NONE) {
                throw new \InvalidArgumentException('plugin.json contains invalid JSON: ' . json_last_error_msg());
            }

            $validation = PluginManifestValidator::validate($decodedManifest);
            $normalized = $validation['normalized'];

            $siteInspection = null;
            if ($validation['ok'] && is_array($normalized)) {
                $entryFile = (string) $normalized['entry'];
                if (!isset($mappedFiles[$entryFile])) {
                    $validation['ok'] = false;
                    $validation['errors'][] = sprintf("Declared entry file '%s' is missing from the archive.", $entryFile);
                }

                if (is_array($normalized['site'] ?? null)) {
                    $siteCfg = $normalized['site'];
                    $docroot = (string) ($siteCfg['docroot'] ?? '');
                    $docrootPrefix = $docroot . '/';
                    $staticCount = 0;
                    $hasIndexHtml = false;
                    $forbiddenInDocroot = [];

                    foreach (array_keys($mappedFiles) as $relPath) {
                        if (!str_starts_with($relPath, $docrootPrefix)) {
                            continue;
                        }
                        $inner = substr($relPath, strlen($docrootPrefix));
                        if ($inner === '') {
                            continue;
                        }
                        $lowerInner = strtolower($inner);
                        $leaf = strtolower(basename($inner));
                        $ext = strtolower((string) pathinfo($leaf, PATHINFO_EXTENSION));
                        $hasDotSegment = false;
                        foreach (explode('/', $inner) as $seg) {
                            if (str_starts_with($seg, '.')) {
                                $hasDotSegment = true;
                                break;
                            }
                        }
                        if (
                            $hasDotSegment
                            || in_array($leaf, ['.htaccess', '.htpasswd', '.env', 'php.ini', '.user.ini', 'web.config'], true)
                            || in_array($ext, ['php', 'phtml', 'phar', 'cgi', 'pl', 'py', 'sh', 'bash', 'exe', 'dll', 'so'], true)
                        ) {
                            $forbiddenInDocroot[] = $relPath;
                            continue;
                        }
                        $staticCount++;
                        if ($lowerInner === 'index.html' || $lowerInner === 'index.htm') {
                            $hasIndexHtml = true;
                        }
                    }

                    if ($forbiddenInDocroot !== []) {
                        $validation['ok'] = false;
                        $validation['errors'][] = sprintf(
                            "site.docroot '%s' must contain static assets only; forbidden files detected: %s.",
                            $docroot,
                            implode(', ', array_slice($forbiddenInDocroot, 0, 5))
                        );
                    }
                    if ($staticCount < 1) {
                        $validation['ok'] = false;
                        $validation['errors'][] = sprintf(
                            "site.docroot '%s' contains no servable static files inside the archive.",
                            $docroot
                        );
                    }

                    $siteInspection = [
                        'is_site_app' => true,
                        'docroot' => $docroot,
                        'static_file_count' => $staticCount,
                        'has_index_html' => $hasIndexHtml,
                        'mount_prefix' => (string) ($siteCfg['mount_prefix'] ?? '/api'),
                        'dynamic_fallback' => (bool) ($siteCfg['dynamic_fallback'] ?? false),
                        'isolated_storage' => (string) ($siteCfg['isolated_storage'] ?? 'per_domain'),
                    ];
                }
            }

            // Static PHP security scan across all .php files
            $phpSources = [];
            foreach ($mappedFiles as $relPath => $zipIdx) {
                $lower = strtolower($relPath);
                if (str_ends_with($lower, '.php') || str_ends_with($lower, '.phtml')) {
                    $src = $zip->getFromIndex($zipIdx);
                    if (is_string($src)) {
                        $phpSources[$relPath] = $src;
                    }
                }
            }

            $scan = PluginSecurityScanner::scanFiles($phpSources);

            return [
                'ok' => $validation['ok'],
                'file_count' => count($mappedFiles),
                'total_uncompressed_bytes' => $totalUncompressed,
                'sha256' => (string) hash_file('sha256', $zipPath),
                'stripped_prefix' => $stripPrefix,
                'files' => array_keys($mappedFiles),
                'manifest_validation' => $validation,
                'manifest' => $normalized,
                'site_inspection' => $siteInspection,
                'security_scan' => $scan,
            ];
        } finally {
            $zip->close();
        }
    }

    /**
     * Atomically extracts a validated staged ZIP into storage/plugins/installed/<slug>/<version>/
     * and invalidates OPcache for extracted PHP files.
     * When `$siteConfig` is present (Site App ZIP), static files under `site.docroot` are packed
     * into an immutable 1-inode `site.zip` inside the version directory rather than unpacked to disk.
     *
     * @param ?array<string, mixed> $siteConfig
     */
    public function extractStagedToVersionDir(
        string $uploadId,
        string $slug,
        string $version,
        string $strippedPrefix,
        ?array $siteConfig = null
    ): string {
        $id = $this->validateUploadId($uploadId);
        $zipPath = $this->stagingPathFor($id);
        return $this->extractZipFileToVersionDir($zipPath, $slug, $version, $strippedPrefix, $siteConfig);
    }

    /**
     * @param ?array<string, mixed> $siteConfig
     */
    public function extractZipFileToVersionDir(
        string $zipPath,
        string $slug,
        string $version,
        string $strippedPrefix,
        ?array $siteConfig = null
    ): string {
        $this->ensureDirs();
        $this->assertSafeSlug($slug);
        $this->assertSafeVersion($version);

        $pluginRoot = $this->installedDir . '/' . $slug;
        if (!is_dir($pluginRoot) && !@mkdir($pluginRoot, 0750, true) && !is_dir($pluginRoot)) {
            throw new \RuntimeException('Failed to create plugin install directory.');
        }

        $targetDir = $pluginRoot . '/' . $version;
        $tmpDir = $pluginRoot . '/.tmp_' . bin2hex(random_bytes(6));
        if (!@mkdir($tmpDir, 0750, true)) {
            throw new \RuntimeException('Failed to create temporary extraction directory.');
        }

        $zip = new \ZipArchive();
        if ($zip->open($zipPath) !== true) {
            $this->removeDirectoryRecursive($tmpDir);
            throw new \RuntimeException('Unable to open staged plugin ZIP for extraction.');
        }

        $siteDocroot = is_array($siteConfig) ? trim(str_replace('\\', '/', (string) ($siteConfig['docroot'] ?? '')), '/') : '';
        $siteDocrootPrefix = $siteDocroot !== '' ? $siteDocroot . '/' : '';
        $siteZip = null;
        $siteZipPath = $tmpDir . '/site.zip';
        if ($siteDocrootPrefix !== '') {
            $siteZip = new \ZipArchive();
            if ($siteZip->open($siteZipPath, \ZipArchive::CREATE | \ZipArchive::OVERWRITE) !== true) {
                $zip->close();
                $this->removeDirectoryRecursive($tmpDir);
                throw new \RuntimeException('Failed to create immutable site.zip bundle for Site App plugin.');
            }
        }

        $extractedPhp = [];
        try {
            for ($i = 0; $i < $zip->numFiles; $i++) {
                $stat = $zip->statIndex($i);
                if (!is_array($stat)) {
                    continue;
                }
                $rawName = str_replace('\\', '/', (string) ($stat['name'] ?? ''));
                if ($rawName === '' || str_ends_with($rawName, '/') || str_starts_with($rawName, '__MACOSX/')) {
                    continue;
                }
                if (str_starts_with($rawName, '/') || preg_match('#(?:^|/)\.\.(?:/|$)#', $rawName) === 1) {
                    continue;
                }

                $rel = $rawName;
                if ($strippedPrefix !== '') {
                    if (!str_starts_with($rel, $strippedPrefix)) {
                        continue;
                    }
                    $rel = substr($rel, strlen($strippedPrefix));
                }
                if ($rel === '' || str_starts_with($rel, '/') || str_contains($rel, '..')) {
                    continue;
                }

                $contents = $zip->getFromIndex($i);
                if (!is_string($contents)) {
                    continue;
                }

                // Pack Site App static docroot files into 1-inode site.zip instead of extracting onto disk
                if ($siteZip !== null && str_starts_with($rel, $siteDocrootPrefix)) {
                    $siteZip->addFromString($rel, $contents);
                    continue;
                }

                // Also mirror optional .papihost/forms/*.json into site.zip for Domain Forms auto-discovery
                if ($siteZip !== null && str_starts_with($rel, '.papihost/forms/') && str_ends_with(strtolower($rel), '.json')) {
                    $siteZip->addFromString($rel, $contents);
                }

                $dest = $tmpDir . '/' . $rel;
                $parent = dirname($dest);
                if (!is_dir($parent) && !@mkdir($parent, 0750, true) && !is_dir($parent)) {
                    throw new \RuntimeException('Failed to create nested plugin directory.');
                }

                if (@file_put_contents($dest, $contents) === false) {
                    throw new \RuntimeException(sprintf("Failed to write plugin file '%s'.", $rel));
                }
                @chmod($dest, 0640);
                if (str_ends_with(strtolower($rel), '.php')) {
                    $extractedPhp[] = $targetDir . '/' . $rel;
                }
            }
        } catch (\Throwable $e) {
            if ($siteZip !== null) {
                $siteZip->close();
            }
            $zip->close();
            $this->removeDirectoryRecursive($tmpDir);
            throw $e;
        }
        if ($siteZip !== null) {
            $siteZip->close();
            @chmod($siteZipPath, 0640);
        }
        $zip->close();

        // Atomic swap into target version directory
        $backupOld = null;
        if (is_dir($targetDir)) {
            $backupOld = $pluginRoot . '/.old_' . bin2hex(random_bytes(4));
            @rename($targetDir, $backupOld);
        }

        if (!@rename($tmpDir, $targetDir)) {
            if ($backupOld !== null && is_dir($backupOld)) {
                @rename($backupOld, $targetDir);
            }
            $this->removeDirectoryRecursive($tmpDir);
            throw new \RuntimeException('Failed to move extracted plugin into versioned directory.');
        }

        if ($backupOld !== null && is_dir($backupOld)) {
            $this->removeDirectoryRecursive($backupOld);
        }

        $this->invalidateOpcacheForFiles($extractedPhp);
        return $targetDir;
    }

    public function deleteStagedUpload(string $uploadId): void
    {
        if (preg_match('/^pzip_[a-f0-9]{16}$/', $uploadId) === 1) {
            $p = $this->stagingPathFor($uploadId);
            if (is_file($p)) {
                @unlink($p);
            }
        }
    }

    public function removePluginFiles(string $slug): void
    {
        $this->assertSafeSlug($slug);
        $dir = $this->installedDir . '/' . $slug;
        if (is_dir($dir)) {
            $this->invalidateOpcacheForDirectory($dir);
            $this->removeDirectoryRecursive($dir);
        }
    }

    public function invalidateOpcacheForDirectory(string $dir): void
    {
        if (!function_exists('opcache_invalidate') || !is_dir($dir)) {
            return;
        }
        $it = new \RecursiveIteratorIterator(
            new \RecursiveDirectoryIterator($dir, \FilesystemIterator::SKIP_DOTS)
        );
        foreach ($it as $fileInfo) {
            if ($fileInfo instanceof \SplFileInfo && $fileInfo->isFile() && strtolower($fileInfo->getExtension()) === 'php') {
                @opcache_invalidate($fileInfo->getPathname(), true);
            }
        }
    }

    /**
     * @param string[] $files
     */
    private function invalidateOpcacheForFiles(array $files): void
    {
        if (!function_exists('opcache_invalidate')) {
            return;
        }
        foreach ($files as $f) {
            if (is_file($f)) {
                @opcache_invalidate($f, true);
            }
        }
    }

    /**
     * IP-pinned HTTPS download with manual redirect verification (max 5 hops), byte cap,
     * and host-bound server-side credential headers (automatically stripped on cross-host redirects).
     *
     * @param ?array{id: string, provider: string, token: string, username: string, allowed_hosts: string[]} $credential
     */
    private function downloadHardenedHttps(string $url, string $destPath, ?array $credential = null): string
    {
        $currentUrl = $url;
        $maxRedirects = 5;

        for ($hop = 0; $hop <= $maxRedirects; $hop++) {
            $validated = ProxySecurityGuard::validateTargetUrlSyntax($currentUrl);
            if ($validated['scheme'] !== 'https') {
                throw new \RuntimeException('Redirect to non-HTTPS URL blocked.');
            }
            $host = strtolower($validated['host']);
            if ($this->allowedZipHosts !== [] && !in_array($host, $this->allowedZipHosts, true)) {
                throw new \RuntimeException(sprintf("Remote host '%s' is not in plugins.allowed_zip_hosts.", $host));
            }

            $ips = ProxySecurityGuard::resolveAndValidatePublicIps($host);
            $pinnedIp = $ips[0];
            $resolveEntry = sprintf('%s:%d:%s', $host, $validated['port'], $pinnedIp);

            $fp = @fopen($destPath, 'wb');
            if ($fp === false) {
                throw new \RuntimeException('Failed to open staging file for remote plugin download.');
            }

            $receivedBytes = 0;
            $overflow = false;
            $locationHeader = '';
            $maxBytes = $this->maxZipBytes;

            $ch = curl_init($currentUrl);
            if ($ch === false) {
                fclose($fp);
                throw new \RuntimeException('Failed to initialize cURL.');
            }

            $reqHeaders = [];
            if ($credential !== null && $credential['token'] !== '' && in_array($host, $credential['allowed_hosts'], true)) {
                $reqHeaders = self::buildCredentialHeaders($credential);
            }

            $curlOpts = [
                CURLOPT_RETURNTRANSFER => false,
                CURLOPT_FOLLOWLOCATION => false,
                CURLOPT_CONNECTTIMEOUT => 10,
                CURLOPT_TIMEOUT => 30,
                CURLOPT_SSL_VERIFYPEER => true,
                CURLOPT_SSL_VERIFYHOST => 2,
                CURLOPT_RESOLVE => [$resolveEntry],
                CURLOPT_USERAGENT => 'PapiHost-PluginInstaller/1.0',
                CURLOPT_HEADERFUNCTION => static function ($curl, string $headerLine) use (&$locationHeader): int {
                    if (stripos($headerLine, 'Location:') === 0) {
                        $locationHeader = trim(substr($headerLine, 9));
                    }
                    return strlen($headerLine);
                },
                CURLOPT_WRITEFUNCTION => static function ($curl, string $chunk) use ($fp, &$receivedBytes, &$overflow, $maxBytes): int {
                    $len = strlen($chunk);
                    $receivedBytes += $len;
                    if ($receivedBytes > $maxBytes) {
                        $overflow = true;
                        return 0;
                    }
                    fwrite($fp, $chunk);
                    return $len;
                },
            ];
            if ($reqHeaders !== []) {
                $curlOpts[CURLOPT_HTTPHEADER] = $reqHeaders;
            }
            curl_setopt_array($ch, $curlOpts);

            $ok = curl_exec($ch);
            $httpCode = (int) curl_getinfo($ch, CURLINFO_HTTP_CODE);
            $curlErr = curl_error($ch);
            curl_close($ch);
            fclose($fp);

            if ($overflow) {
                @unlink($destPath);
                throw new \InvalidArgumentException(sprintf('Remote plugin ZIP exceeds maximum size of %d MB.', (int) ($this->maxZipBytes / 1048576)));
            }

            if ($ok === false && $httpCode === 0) {
                @unlink($destPath);
                throw new \RuntimeException('Network error downloading plugin archive: ' . $curlErr);
            }

            if (in_array($httpCode, [301, 302, 303, 307, 308], true) && $locationHeader !== '') {
                @unlink($destPath);
                if (str_starts_with($locationHeader, '/')) {
                    $currentUrl = 'https://' . $host . $locationHeader;
                } else {
                    $currentUrl = $locationHeader;
                }
                continue;
            }

            if ($httpCode < 200 || $httpCode >= 300) {
                @unlink($destPath);
                throw new \RuntimeException(sprintf('Remote server returned HTTP %d.', $httpCode));
            }

            @chmod($destPath, 0640);
            return $currentUrl;
        }

        throw new \RuntimeException('Too many redirects while downloading plugin archive.');
    }

    /**
     * @return ?array{id: string, provider: string, token: string, username: string, allowed_hosts: string[]}
     */
    private function resolveCredentialProfile(?string $credentialId): ?array
    {
        $clean = trim((string) ($credentialId ?? ''));
        if ($clean === '') {
            return null;
        }
        if (preg_match('/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/', $clean) !== 1) {
            throw new \InvalidArgumentException('Invalid credential_id format.');
        }
        if (!isset($this->gitCredentials[$clean])) {
            throw new \InvalidArgumentException(sprintf("Git credential profile '%s' is not defined in plugins.git_credentials.", $clean));
        }
        $profile = $this->gitCredentials[$clean];
        if ($profile['token'] === '') {
            throw new \RuntimeException(sprintf("Git credential profile '%s' has an empty token in server configuration.", $clean));
        }
        return $profile;
    }

    /**
     * @param array{id: string, provider: string, token: string, username: string, allowed_hosts: string[]} $credential
     * @return string[]
     */
    private static function buildCredentialHeaders(array $credential): array
    {
        return match ($credential['provider']) {
            'gitlab' => ['PRIVATE-TOKEN: ' . $credential['token']],
            'bitbucket', 'basic' => [
                'Authorization: Basic ' . base64_encode(($credential['username'] !== '' ? $credential['username'] : 'x-token-auth') . ':' . $credential['token']),
            ],
            default => ['Authorization: Bearer ' . $credential['token']],
        };
    }

    /**
     * @return string[]
     */
    private static function defaultHostsForProvider(string $provider): array
    {
        return match ($provider) {
            'github' => ['github.com', 'api.github.com', 'codeload.github.com'],
            'gitlab' => ['gitlab.com'],
            'bitbucket' => ['bitbucket.org'],
            'codeberg' => ['codeberg.org'],
            default => [],
        };
    }

    /**
     * @param string[] $paths
     */
    private function detectSingleRootPrefix(array $paths): string
    {
        $topDirs = [];
        foreach ($paths as $p) {
            if (!str_contains($p, '/')) {
                return '';
            }
            $first = strstr($p, '/', true);
            if (!is_string($first) || $first === '') {
                return '';
            }
            $topDirs[$first] = true;
            if (count($topDirs) > 1) {
                return '';
            }
        }
        $keys = array_keys($topDirs);
        return count($keys) === 1 ? $keys[0] . '/' : '';
    }

    private function ensureDirs(): void
    {
        foreach ([$this->storageDir, $this->stagingDir, $this->installedDir] as $dir) {
            if (!is_dir($dir) && !@mkdir($dir, 0750, true) && !is_dir($dir)) {
                throw new \RuntimeException(sprintf("Failed to create plugin directory '%s'.", $dir));
            }
        }
        $ht = $this->storageDir . '/.htaccess';
        if (!is_file($ht)) {
            @file_put_contents($ht, "Require all denied\n");
        }
    }

    private function cleanupStaleStaging(): void
    {
        if (!is_dir($this->stagingDir)) {
            return;
        }
        $cutoff = time() - 3600;
        $entries = @scandir($this->stagingDir);
        if (!is_array($entries)) {
            return;
        }
        foreach ($entries as $entry) {
            if (!str_starts_with($entry, 'pzip_')) {
                continue;
            }
            $full = $this->stagingDir . '/' . $entry;
            if (is_file($full) && ((int) (@filemtime($full) ?: 0)) < $cutoff) {
                @unlink($full);
            }
        }
    }

    private function validateUploadId(string $uploadId): string
    {
        $clean = trim($uploadId);
        if (preg_match('/^pzip_[a-f0-9]{16}$/', $clean) !== 1) {
            throw new \InvalidArgumentException('Invalid plugin upload_id format.');
        }
        return $clean;
    }

    private function stagingPathFor(string $uploadId): string
    {
        return $this->stagingDir . '/' . $uploadId . '.zip';
    }

    private function assertSafeSlug(string $slug): void
    {
        if (preg_match(PluginManifestValidator::SLUG_REGEX, $slug) !== 1) {
            throw new \InvalidArgumentException('Invalid plugin slug.');
        }
    }

    private function assertSafeVersion(string $version): void
    {
        if (preg_match(PluginManifestValidator::SEMVER_REGEX, $version) !== 1) {
            throw new \InvalidArgumentException('Invalid plugin version.');
        }
    }

    private function removeDirectoryRecursive(string $dir): void
    {
        if (!is_dir($dir)) {
            return;
        }
        $it = new \RecursiveIteratorIterator(
            new \RecursiveDirectoryIterator($dir, \FilesystemIterator::SKIP_DOTS),
            \RecursiveIteratorIterator::CHILD_FIRST
        );
        foreach ($it as $item) {
            if ($item instanceof \SplFileInfo) {
                if ($item->isDir() && !$item->isLink()) {
                    @rmdir($item->getPathname());
                } else {
                    @unlink($item->getPathname());
                }
            }
        }
        @rmdir($dir);
    }
}
