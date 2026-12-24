<?php
declare(strict_types=1);

namespace PapiHost\Domains;

use PapiHost\Cache\CacheSecurityException;
use PapiHost\Cache\SafePath;
use PapiHost\Forms\FormSchemaValidator;
use ZipArchive;

/**
 * Hardened ZIP archive acquisition, folder-tree inspection, and atomic publishing service
 * for `zip_site` multi-domain hosting on IONOS shared hosting.
 *
 * Supports three unified archive sources feeding `storage/domains/_staging/dzip_<id>.zip`:
 *  1. Chunked base64 upload (`stageZipChunk`) — bypasses proxy & IONOS `post_max_size` limits.
 *  2. GitHub repository URL (`fetchZipFromUrl`) — normalizes repo, `/tree/<ref>`,
 *     `/tree/<ref>/<subpath>`, archive, and release ZIP URLs; auto-suggests matching subpath docroot.
 *  3. Direct HTTPS `.zip` URL (`fetchZipFromUrl`) — HTTPS-only, per-hop `ProxySecurityGuard`
 *     SSRF validation + `CURLOPT_RESOLVE` IP pinning, optional `allowed_zip_hosts` lockdown,
 *     and streaming byte cap.
 */
final class DomainZipService
{
    public const DEFAULT_MAX_ZIP_BYTES = 50 * 1024 * 1024;              // 50 MB compressed
    public const DEFAULT_MAX_UNCOMPRESSED_BYTES = 150 * 1024 * 1024;    // 150 MB uncompressed
    public const DEFAULT_MAX_SINGLE_FILE_BYTES = 20 * 1024 * 1024;      // 20 MB single asset
    public const DEFAULT_MAX_ZIP_FILES = 5000;
    public const DEFAULT_STAGED_TTL_SEC = 3600;
    public const MAX_STAGE_CHUNKS = 200;
    public const MAX_URL_REDIRECTS = 5;

    private const UPLOAD_ID_REGEX = '/^dzip_[a-f0-9]{16}$/D';
    private const CONTROL_CHAR_REGEX = '/[\x00-\x1F\x7F]/';

    private const POSIX_TYPE_MASK = 0170000;
    private const POSIX_TYPE_REGULAR = 0100000;
    private const POSIX_TYPE_DIR = 0040000;
    private const POSIX_TYPE_SYMLINK = 0120000;

    /** @var string[] */
    private const FORBIDDEN_EXTENSIONS = [
        'php',
        'phtml',
        'phar',
        'php3',
        'php4',
        'php5',
        'php7',
        'php8',
        'phps',
        'pht',
        'inc',
        'cgi',
        'pl',
        'py',
        'sh',
        'shtml',
        'asp',
        'aspx',
        'jsp',
        'jspx',
        'cfm',
        'rb',
        'bash',
        'zsh',
        'bat',
        'cmd',
        'exe',
        'dll',
        'so',
        'msi',
        'htaccess',
        'htpasswd',
        'ini',
    ];

    /** @var string[] */
    private const FORBIDDEN_FILENAMES = [
        '.htaccess',
        '.htpasswd',
        'php.ini',
        '.user.ini',
        'web.config',
        '.env',
    ];

    /** @var string[] */
    private const SENSITIVE_QUERY_KEYS = [
        'token',
        'access_token',
        'auth',
        'apikey',
        'api_key',
        'key',
        'sig',
        'signature',
        'x-amz-signature',
        'x-amz-credential',
        'x-amz-security-token',
        'x-goog-signature',
        'x-goog-credential',
        'password',
        'secret',
    ];

    /** @var string[] */
    private const PREFERRED_DOCROOT_NAMES = [
        'dist',
        'build',
        'public',
        'out',
        'docs',
        'www',
        'site',
        '_site',
        'web',
    ];

    private readonly string $domainsStorageDir;
    private readonly int $maxZipBytes;
    private readonly int $maxUncompressedBytes;
    private readonly int $maxSingleFileBytes;
    private readonly int $maxZipFiles;
    private readonly int $stagedTtlSec;
    /** @var string[] */
    private readonly array $allowedZipHosts;

    /**
     * @param array<string, mixed> $domainsManagerConfig
     */
    public function __construct(string $domainsStorageDir, array $domainsManagerConfig = [])
    {
        $trimmed = rtrim(trim($domainsStorageDir), '/\\');
        if ($trimmed === '' || preg_match(self::CONTROL_CHAR_REGEX, $trimmed) === 1) {
            throw new \InvalidArgumentException('Invalid domains storage directory.');
        }

        $this->domainsStorageDir = $trimmed;
        $this->maxZipBytes = max(
            64 * 1024,
            min(250 * 1024 * 1024, (int) ($domainsManagerConfig['max_zip_bytes'] ?? self::DEFAULT_MAX_ZIP_BYTES))
        );
        $this->maxUncompressedBytes = max(
            256 * 1024,
            min(512 * 1024 * 1024, (int) ($domainsManagerConfig['max_zip_uncompressed_bytes'] ?? self::DEFAULT_MAX_UNCOMPRESSED_BYTES))
        );
        $this->maxSingleFileBytes = max(
            16 * 1024,
            min(100 * 1024 * 1024, (int) ($domainsManagerConfig['max_zip_single_file_bytes'] ?? self::DEFAULT_MAX_SINGLE_FILE_BYTES))
        );
        $this->maxZipFiles = max(
            10,
            min(50000, (int) ($domainsManagerConfig['max_zip_files'] ?? self::DEFAULT_MAX_ZIP_FILES))
        );
        $this->stagedTtlSec = max(
            60,
            min(86400, (int) ($domainsManagerConfig['staged_zip_ttl_sec'] ?? self::DEFAULT_STAGED_TTL_SEC))
        );

        $rawHosts = $domainsManagerConfig['allowed_zip_hosts'] ?? [];
        $normalizedAllowed = [];
        if (is_array($rawHosts)) {
            foreach ($rawHosts as $item) {
                if (!is_string($item)) {
                    continue;
                }
                $clean = strtolower(trim($item));
                if ($clean !== '' && preg_match(self::CONTROL_CHAR_REGEX, $clean) !== 1) {
                    $normalizedAllowed[] = $clean;
                }
            }
        }
        $this->allowedZipHosts = array_values(array_unique($normalizedAllowed));
    }

    public function maxZipBytes(): int
    {
        return $this->maxZipBytes;
    }

    public function maxUncompressedBytes(): int
    {
        return $this->maxUncompressedBytes;
    }

    public function maxSingleFileBytes(): int
    {
        return $this->maxSingleFileBytes;
    }

    public function maxZipFiles(): int
    {
        return $this->maxZipFiles;
    }

    /**
     * @return string[]
     */
    public function allowedZipHosts(): array
    {
        return $this->allowedZipHosts;
    }

    /**
     * Stages a sequential base64 chunk of a domain site ZIP archive under
     * `storage/domains/_staging/dzip_<16hex>.zip`.
     *
     * @param array<string, mixed> $params
     * @return array<string, mixed>
     */
    public function stageZipChunk(array $params): array
    {
        $this->assertZipExtensionAvailable();

        $chunkIndex = (int) ($params['chunk_index'] ?? -1);
        $totalChunks = (int) ($params['total_chunks'] ?? 0);
        $chunkBase64 = (string) ($params['chunk_base64'] ?? '');
        $expectedSha256 = strtolower(trim((string) ($params['sha256'] ?? '')));

        if ($totalChunks < 1 || $totalChunks > self::MAX_STAGE_CHUNKS) {
            throw new \InvalidArgumentException(
                sprintf('total_chunks must be between 1 and %d.', self::MAX_STAGE_CHUNKS)
            );
        }

        if ($chunkIndex < 0 || $chunkIndex >= $totalChunks) {
            throw new \InvalidArgumentException('chunk_index must be between 0 and total_chunks - 1.');
        }

        if ($chunkBase64 === '') {
            throw new \InvalidArgumentException('chunk_base64 cannot be empty.');
        }

        $chunkBytes = base64_decode($chunkBase64, true);
        if (!is_string($chunkBytes) || strlen($chunkBytes) === 0) {
            throw new \InvalidArgumentException('Invalid base64 chunk payload.');
        }

        $stageDir = $this->ensureStagingDir();
        $this->pruneStaleStagedUploads($stageDir);

        $rawUploadId = trim((string) ($params['upload_id'] ?? ''));
        if ($chunkIndex === 0 && $rawUploadId === '') {
            $uploadId = 'dzip_' . bin2hex(random_bytes(8));
        } else {
            $uploadId = $this->validateUploadId($rawUploadId);
        }

        $zipPath = $stageDir . DIRECTORY_SEPARATOR . $uploadId . '.zip';
        $metaPath = $stageDir . DIRECTORY_SEPARATOR . $uploadId . '.json';

        if (is_link($zipPath) || is_link($metaPath)) {
            throw new \RuntimeException('Staged ZIP upload path must not be a symbolic link.');
        }

        if ($chunkIndex === 0) {
            $meta = [
                'upload_id' => $uploadId,
                'source_type' => DomainRecord::ZIP_SOURCE_UPLOAD,
                'source_url' => null,
                'suggested_subpath' => null,
                'total_chunks' => $totalChunks,
                'next_chunk' => 0,
                'received_bytes' => 0,
                'complete' => false,
                'sha256' => null,
                'created_at' => gmdate('c'),
                'updated_at' => gmdate('c'),
            ];
            if (is_file($zipPath)) {
                @unlink($zipPath);
            }
        } else {
            if (!is_file($metaPath) || !is_file($zipPath)) {
                throw new \InvalidArgumentException('Staged ZIP upload not found. Start from chunk_index 0.');
            }
            $decoded = json_decode((string) @file_get_contents($metaPath), true);
            if (!is_array($decoded)) {
                throw new \RuntimeException('Corrupt staged ZIP upload metadata.');
            }
            $meta = $decoded;
            if ((int) ($meta['total_chunks'] ?? 0) !== $totalChunks) {
                throw new \InvalidArgumentException('total_chunks does not match initial chunk.');
            }
            if ((int) ($meta['next_chunk'] ?? -1) !== $chunkIndex) {
                throw new \InvalidArgumentException(
                    sprintf(
                        'Out-of-order chunk: expected chunk_index %d, received %d.',
                        (int) ($meta['next_chunk'] ?? 0),
                        $chunkIndex
                    )
                );
            }
        }

        $newTotalBytes = (int) ($meta['received_bytes'] ?? 0) + strlen($chunkBytes);
        if ($newTotalBytes > $this->maxZipBytes) {
            @unlink($zipPath);
            @unlink($metaPath);
            throw new \InvalidArgumentException(
                sprintf('Uploaded ZIP archive exceeds maximum allowed size (%d bytes).', $this->maxZipBytes)
            );
        }

        $flags = $chunkIndex === 0 ? LOCK_EX : (FILE_APPEND | LOCK_EX);
        $written = @file_put_contents($zipPath, $chunkBytes, $flags);
        if ($written === false || $written !== strlen($chunkBytes)) {
            @unlink($zipPath);
            @unlink($metaPath);
            throw new \RuntimeException('Failed to write staged ZIP chunk.');
        }
        @chmod($zipPath, 0640);

        $complete = ($chunkIndex + 1) === $totalChunks;
        $actualSha256 = $complete ? (string) hash_file('sha256', $zipPath) : null;

        if ($complete && $expectedSha256 !== '') {
            if (preg_match('/^[a-f0-9]{64}$/D', $expectedSha256) !== 1) {
                @unlink($zipPath);
                @unlink($metaPath);
                throw new \InvalidArgumentException('Expected sha256 must be a 64-character lowercase hex digest.');
            }
            if (!hash_equals($expectedSha256, (string) $actualSha256)) {
                @unlink($zipPath);
                @unlink($metaPath);
                throw new \InvalidArgumentException('Staged ZIP SHA-256 checksum mismatch.');
            }
        }

        if ($complete && !$this->isValidZipArchiveFile($zipPath)) {
            @unlink($zipPath);
            @unlink($metaPath);
            throw new \InvalidArgumentException('Uploaded file is not a valid ZIP archive.');
        }

        $meta['next_chunk'] = $chunkIndex + 1;
        $meta['received_bytes'] = $newTotalBytes;
        $meta['complete'] = $complete;
        $meta['sha256'] = $actualSha256;
        $meta['updated_at'] = gmdate('c');
        $this->writeJsonAtomically($metaPath, $meta);

        return [
            'upload_id' => $uploadId,
            'source_type' => DomainRecord::ZIP_SOURCE_UPLOAD,
            'chunk_index' => $chunkIndex,
            'total_chunks' => $totalChunks,
            'received_bytes' => $newTotalBytes,
            'max_zip_bytes' => $this->maxZipBytes,
            'complete' => $complete,
            'sha256' => $actualSha256,
        ];
    }

    /**
     * Normalizes a GitHub repository URL or direct HTTPS `.zip` URL into a deterministic
     * download plan, extracting source provenance (`github` | `url`) and any inner subpath hint.
     *
     * Supported GitHub formats:
     *  - `https://github.com/{owner}/{repo}` (or `.git`) -> `/archive/HEAD.zip` (or branch ref)
     *  - `https://github.com/{owner}/{repo}/tree/{ref}` -> `/archive/refs/heads/{ref}.zip` (+ fallback `/archive/refs/tags/{ref}.zip`)
     *  - `https://github.com/{owner}/{repo}/tree/{ref}/{subpath}` -> downloads ref archive & sets `suggested_subpath`
     *  - `https://github.com/{owner}/{repo}/archive/...zip`
     *  - `https://github.com/{owner}/{repo}/releases/download/{tag}/{asset}.zip`
     *  - `https://codeload.github.com/{owner}/{repo}/zip/...`
     *
     * @param string[] $blockedHosts
     * @return array{
     *     source_type: string,
     *     source_url: string,
     *     download_url: string,
     *     fallback_download_urls: string[],
     *     suggested_subpath: ?string,
     *     branch: ?string
     * }
     */
    public function resolveRemoteZipUrl(string $rawUrl, ?string $branch = null, array $blockedHosts = []): array
    {
        $trimmed = trim($rawUrl);
        if ($trimmed === '' || strlen($trimmed) > 2048 || preg_match(self::CONTROL_CHAR_REGEX, $trimmed) === 1) {
            throw new \InvalidArgumentException('Remote ZIP URL is empty, too long, or contains control characters.');
        }

        // Strip any client-only #fragment before network requests
        $fragmentPos = strpos($trimmed, '#');
        if ($fragmentPos !== false) {
            $trimmed = substr($trimmed, 0, $fragmentPos);
        }

        $parsed = ProxySecurityGuard::validateTargetUrlSyntax($trimmed, $blockedHosts);
        if ($parsed['scheme'] !== 'https') {
            throw new \InvalidArgumentException('Remote ZIP URL must use https://.');
        }
        if ($parsed['port'] !== 443) {
            throw new \InvalidArgumentException('Remote ZIP URL must use standard HTTPS port 443.');
        }

        $host = $parsed['host'];
        $cleanBranch = $branch !== null ? trim($branch) : '';
        if ($cleanBranch !== '') {
            if (
                strlen($cleanBranch) > 128
                || preg_match(self::CONTROL_CHAR_REGEX, $cleanBranch) === 1
                || str_contains($cleanBranch, '..')
                || str_contains($cleanBranch, '\\')
                || preg_match('/^[A-Za-z0-9._\/-]+$/D', $cleanBranch) !== 1
                || str_starts_with($cleanBranch, '/')
                || str_ends_with($cleanBranch, '/')
            ) {
                throw new \InvalidArgumentException('Invalid Git branch or tag reference.');
            }
        }

        $path = $parsed['path'];
        $sanitizedSourceUrl = $this->sanitizePersistedSourceUrl($trimmed);

        // GitHub codeload or release asset direct download URLs
        if (
            $host === 'codeload.github.com'
            || $host === 'objects.githubusercontent.com'
            || $host === 'release-assets.githubusercontent.com'
        ) {
            return [
                'source_type' => DomainRecord::ZIP_SOURCE_GITHUB,
                'source_url' => $sanitizedSourceUrl,
                'download_url' => $trimmed,
                'fallback_download_urls' => [],
                'suggested_subpath' => null,
                'branch' => $cleanBranch !== '' ? $cleanBranch : null,
            ];
        }

        // GitHub repository / tree / archive / release URLs
        if ($host === 'github.com' || $host === 'www.github.com') {
            $segments = array_values(array_filter(
                explode('/', trim($path, '/')),
                static fn(string $seg): bool => $seg !== ''
            ));

            if (count($segments) < 2) {
                throw new \InvalidArgumentException(
                    'GitHub URL must include owner and repository name (e.g. https://github.com/owner/repo).'
                );
            }

            $owner = $segments[0];
            $repo = $segments[1];
            if (str_ends_with(strtolower($repo), '.git')) {
                $repo = substr($repo, 0, -4);
            }

            if (
                preg_match('/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/D', $owner) !== 1
                || preg_match('/^[A-Za-z0-9._-]{1,100}$/D', $repo) !== 1
                || $repo === '.'
                || $repo === '..'
            ) {
                throw new \InvalidArgumentException('Invalid GitHub owner or repository name.');
            }

            $repoBase = 'https://github.com/' . rawurlencode($owner) . '/' . rawurlencode($repo);

            // Already a direct GitHub archive or release ZIP asset URL
            if (
                count($segments) >= 3
                && ($segments[2] === 'archive' || $segments[2] === 'releases')
            ) {
                if ($segments[2] === 'releases' && !str_ends_with(strtolower($path), '.zip')) {
                    throw new \InvalidArgumentException(
                        'GitHub release URL must point directly to a .zip asset (e.g. .../releases/download/v1.0.0/site.zip).'
                    );
                }

                return [
                    'source_type' => DomainRecord::ZIP_SOURCE_GITHUB,
                    'source_url' => $sanitizedSourceUrl,
                    'download_url' => $trimmed,
                    'fallback_download_urls' => [],
                    'suggested_subpath' => null,
                    'branch' => $cleanBranch !== '' ? $cleanBranch : null,
                ];
            }

            // Repo root: https://github.com/{owner}/{repo}
            if (count($segments) === 2) {
                if ($cleanBranch !== '') {
                    $candidates = $this->buildGitHubRefArchiveUrls($repoBase, $cleanBranch);
                    return [
                        'source_type' => DomainRecord::ZIP_SOURCE_GITHUB,
                        'source_url' => $repoBase . '/tree/' . $this->encodePathSegments($cleanBranch),
                        'download_url' => $candidates[0],
                        'fallback_download_urls' => array_slice($candidates, 1),
                        'suggested_subpath' => null,
                        'branch' => $cleanBranch,
                    ];
                }

                return [
                    'source_type' => DomainRecord::ZIP_SOURCE_GITHUB,
                    'source_url' => $repoBase,
                    'download_url' => $repoBase . '/archive/HEAD.zip',
                    'fallback_download_urls' => [
                        $repoBase . '/archive/refs/heads/main.zip',
                        $repoBase . '/archive/refs/heads/master.zip',
                    ],
                    'suggested_subpath' => null,
                    'branch' => null,
                ];
            }

            // Tree URL: https://github.com/{owner}/{repo}/tree/{ref}[/{subpath...}]
            if ($segments[2] === 'tree' && count($segments) >= 4) {
                $urlRef = rawurldecode($segments[3]);
                $effectiveRef = $cleanBranch !== '' ? $cleanBranch : $urlRef;

                if (
                    $effectiveRef === ''
                    || preg_match(self::CONTROL_CHAR_REGEX, $effectiveRef) === 1
                    || str_contains($effectiveRef, '..')
                    || str_contains($effectiveRef, '\\')
                ) {
                    throw new \InvalidArgumentException('Invalid GitHub branch or tag in /tree/ URL.');
                }

                $subpathSegments = array_slice($segments, 4);
                $suggestedSubpath = null;
                if ($subpathSegments !== []) {
                    $decodedSub = implode('/', array_map('rawurldecode', $subpathSegments));
                    $suggestedSubpath = $this->normalizeDocroot($decodedSub);
                    if ($suggestedSubpath === '') {
                        $suggestedSubpath = null;
                    }
                }

                $candidates = $this->buildGitHubRefArchiveUrls($repoBase, $effectiveRef);
                $canonicalSource = $repoBase . '/tree/' . $this->encodePathSegments($effectiveRef)
                    . ($suggestedSubpath !== null ? '/' . $this->encodePathSegments($suggestedSubpath) : '');

                return [
                    'source_type' => DomainRecord::ZIP_SOURCE_GITHUB,
                    'source_url' => $canonicalSource,
                    'download_url' => $candidates[0],
                    'fallback_download_urls' => array_slice($candidates, 1),
                    'suggested_subpath' => $suggestedSubpath,
                    'branch' => $effectiveRef,
                ];
            }

            throw new \InvalidArgumentException(
                'Unsupported GitHub URL format. Provide a repository root (github.com/owner/repo), /tree/<branch>[/<folder>], or a release .zip URL.'
            );
        }

        // Generic direct HTTPS ZIP URL (S3, Cloudflare R2, GitLab, custom CDN, etc.)
        return [
            'source_type' => DomainRecord::ZIP_SOURCE_URL,
            'source_url' => $sanitizedSourceUrl,
            'download_url' => $trimmed,
            'fallback_download_urls' => [],
            'suggested_subpath' => null,
            'branch' => null,
        ];
    }

    /**
     * Safely downloads a ZIP archive from a GitHub repository URL or direct HTTPS `.zip` URL
     * into `storage/domains/_staging/dzip_<id>.zip`, runs central-directory folder inspection,
     * and returns `upload_id`, metadata, `suggested_docroot`, and the full folder tree.
     *
     * @param string[] $blockedHosts Lowercase managed/management hostnames blocked to prevent self-fetches.
     * @param (callable(string): string[])|null $dnsResolver Optional deterministic DNS resolver for CLI tests.
     * @param (callable(string, string, int, string, string, int): array{status: int, headers: array<string, string>, bytes_written: int})|null $httpFetcher Optional deterministic HTTP fetcher for CLI tests.
     * @return array<string, mixed>
     */
    public function fetchZipFromUrl(
        string $rawUrl,
        ?string $branch = null,
        ?string $expectedSha256 = null,
        array $blockedHosts = [],
        ?callable $dnsResolver = null,
        ?callable $httpFetcher = null
    ): array {
        $this->assertZipExtensionAvailable();

        $expectedHash = strtolower(trim((string) ($expectedSha256 ?? '')));
        if ($expectedHash !== '' && preg_match('/^[a-f0-9]{64}$/D', $expectedHash) !== 1) {
            throw new \InvalidArgumentException('Expected sha256 must be a 64-character lowercase hex digest.');
        }

        $plan = $this->resolveRemoteZipUrl($rawUrl, $branch, $blockedHosts);

        $stageDir = $this->ensureStagingDir();
        $this->pruneStaleStagedUploads($stageDir);

        $uploadId = 'dzip_' . bin2hex(random_bytes(8));
        $zipPath = $stageDir . DIRECTORY_SEPARATOR . $uploadId . '.zip';
        $metaPath = $stageDir . DIRECTORY_SEPARATOR . $uploadId . '.json';

        $candidateUrls = array_values(array_unique(array_merge(
            [$plan['download_url']],
            $plan['fallback_download_urls']
        )));

        $downloadResult = null;
        $lastError = null;

        foreach ($candidateUrls as $index => $candidateUrl) {
            try {
                $downloadResult = $this->downloadSafeZipToFile(
                    $candidateUrl,
                    $zipPath,
                    $blockedHosts,
                    $dnsResolver,
                    $httpFetcher
                );
                break;
            } catch (\Throwable $e) {
                $lastError = $e;
                @unlink($zipPath);
                // Only fall back to alternate GitHub ref URLs on HTTP 404; never bypass security blocks
                $isFallbackEligible = $index < (count($candidateUrls) - 1)
                    && $e instanceof \RuntimeException
                    && str_contains($e->getMessage(), 'HTTP 404');
                if (!$isFallbackEligible) {
                    throw $e;
                }
            }
        }

        if ($downloadResult === null) {
            throw $lastError ?? new \RuntimeException('Failed to download remote ZIP archive.');
        }

        $sizeBytes = (int) $downloadResult['size_bytes'];
        $actualSha256 = (string) hash_file('sha256', $zipPath);

        if ($expectedHash !== '' && !hash_equals($expectedHash, $actualSha256)) {
            @unlink($zipPath);
            throw new \InvalidArgumentException('Downloaded ZIP SHA-256 checksum mismatch.');
        }

        if (!$this->isValidZipArchiveFile($zipPath)) {
            @unlink($zipPath);
            throw new \InvalidArgumentException('Downloaded remote file is not a valid ZIP archive.');
        }

        try {
            $inspection = $this->inspectZipFolders($zipPath, null, $plan['suggested_subpath']);
        } catch (\Throwable $e) {
            @unlink($zipPath);
            throw $e;
        }

        $now = gmdate('c');
        $meta = [
            'upload_id' => $uploadId,
            'source_type' => $plan['source_type'],
            'source_url' => $plan['source_url'],
            'resolved_download_url' => $downloadResult['final_url'],
            'suggested_subpath' => $plan['suggested_subpath'],
            'total_chunks' => 1,
            'next_chunk' => 1,
            'received_bytes' => $sizeBytes,
            'complete' => true,
            'sha256' => $actualSha256,
            'created_at' => $now,
            'updated_at' => $now,
        ];
        $this->writeJsonAtomically($metaPath, $meta);

        return [
            'upload_id' => $uploadId,
            'source_type' => $plan['source_type'],
            'source_url' => $plan['source_url'],
            'resolved_download_url' => $downloadResult['final_url'],
            'redirects_followed' => $downloadResult['redirects'],
            'sha256' => $actualSha256,
            'size_bytes' => $sizeBytes,
            'max_zip_bytes' => $this->maxZipBytes,
            'suggested_subpath' => $plan['suggested_subpath'],
            'suggested_docroot' => $inspection['suggested_docroot'],
            'inspection' => $inspection,
        ];
    }

    /**
     * Inspects a completed staged upload by `upload_id`.
     *
     * @return array<string, mixed>
     */
    public function inspectStagedUpload(string $rawUploadId, ?string $selectedDocroot = null): array
    {
        $uploadId = $this->validateUploadId($rawUploadId);
        $staged = $this->loadCompletedStagedUpload($uploadId);

        $inspection = $this->inspectZipFolders(
            $staged['zip_path'],
            $selectedDocroot,
            is_string($staged['meta']['suggested_subpath'] ?? null) ? $staged['meta']['suggested_subpath'] : null
        );
        $inspection['upload_id'] = $uploadId;
        $inspection['source_type'] = (string) ($staged['meta']['source_type'] ?? DomainRecord::ZIP_SOURCE_UPLOAD);
        $inspection['source_url'] = is_string($staged['meta']['source_url'] ?? null)
            ? $staged['meta']['source_url']
            : null;
        $inspection['zip_sha256'] = (string) ($staged['meta']['sha256'] ?? hash_file('sha256', $staged['zip_path']));
        $inspection['zip_size_bytes'] = (int) (@filesize($staged['zip_path']) ?: 0);

        return $inspection;
    }

    /**
     * Scans a confined ZIP archive's central directory in read-only mode (`ZipArchive::RDONLY`).
     *
     * Hard-rejects:
     *  - Zip Slip (`..`), backslashes, drive prefixes, control characters, null bytes
     *  - POSIX symlinks (`0120000`) and non-regular file types
     *  - Excessive file counts (`> max_zip_files`), single file size (`> max_zip_single_file_bytes`),
     *    and cumulative uncompressed size (`> max_zip_uncompressed_bytes`)
     *
     * Skips & warns (without breaking valid archives):
     *  - Executables & server config files (`.php`, `.phtml`, `.phar`, `.htaccess`, `.env`, etc.)
     *  - Hidden dotfiles / dot-directories (`.git/`, `.DS_Store`) and macOS `__MACOSX/` metadata
     *
     * @return array<string, mixed>
     */
    public function inspectZipFolders(
        string $zipPath,
        ?string $selectedDocroot = null,
        ?string $suggestedSubpath = null
    ): array {
        $this->assertZipExtensionAvailable();
        $realZip = $this->resolveConfinedArchivePath($zipPath);

        $normalizedSelected = $selectedDocroot !== null ? $this->normalizeDocroot($selectedDocroot) : null;
        $normalizedSuggestedSub = ($suggestedSubpath !== null && trim($suggestedSubpath) !== '')
            ? $this->normalizeDocroot($suggestedSubpath)
            : null;

        $zip = new ZipArchive();
        $openResult = $zip->open($realZip, ZipArchive::RDONLY);
        if ($openResult !== true) {
            throw new \InvalidArgumentException(
                sprintf('Unable to open ZIP archive in read-only mode (code %d).', is_int($openResult) ? $openResult : -1)
            );
        }

        $totalEntries = $zip->numFiles;
        if ($totalEntries < 0) {
            $zip->close();
            throw new \InvalidArgumentException('ZIP archive reported an invalid entry count.');
        }
        if ($totalEntries > $this->maxZipFiles) {
            $zip->close();
            throw new \InvalidArgumentException(
                sprintf('ZIP archive contains %d entries, exceeding maximum allowed limit (%d).', $totalEntries, $this->maxZipFiles)
            );
        }

        /** @var array<string, array{path: string, name: string, depth: int, has_index_html: bool, direct_files: int, total_files: int, total_bytes: int, sample_files: string[]}> $folders */
        $folders = [
            '' => [
                'path' => '',
                'name' => '/ (Archive Root)',
                'depth' => 0,
                'has_index_html' => false,
                'direct_files' => 0,
                'total_files' => 0,
                'total_bytes' => 0,
                'sample_files' => [],
            ],
        ];

        $totalUncompressedBytes = 0;
        $servableFileCount = 0;
        $servableBytes = 0;

        /** @var string[] $skippedExecutables */
        $skippedExecutables = [];
        /** @var string[] $skippedDotfiles */
        $skippedDotfiles = [];
        /** @var string[] $skippedMacos */
        $skippedMacos = [];
        /** @var array<int, array<string, mixed>> $detectedForms */
        $detectedForms = [];
        /** @var array<string, bool> $topLevelDirs */
        $topLevelDirs = [];
        /** @var array<string, bool> $seenFileEntries */
        $seenFileEntries = [];

        try {
            for ($i = 0; $i < $totalEntries; $i++) {
                $stat = $zip->statIndex($i);
                if (!is_array($stat)) {
                    throw new \InvalidArgumentException(sprintf('Unable to read ZIP entry metadata at index %d.', $i));
                }

                $rawName = (string) ($stat['name'] ?? '');
                if ($rawName === '') {
                    throw new \InvalidArgumentException('ZIP archive contains an empty entry name.');
                }

                // Reject POSIX symlinks and non-regular entries across the entire archive
                $opsys = 0;
                $attr = 0;
                if ($zip->getExternalAttributesIndex($i, $opsys, $attr)) {
                    $posixMode = ($attr >> 16) & self::POSIX_TYPE_MASK;
                    if ($posixMode === self::POSIX_TYPE_SYMLINK) {
                        throw new \InvalidArgumentException(
                            sprintf("Symbolic link ZIP entry '%s' is not allowed.", $rawName)
                        );
                    }
                    if ($posixMode !== 0 && $posixMode !== self::POSIX_TYPE_REGULAR && $posixMode !== self::POSIX_TYPE_DIR) {
                        throw new \InvalidArgumentException(
                            sprintf("Non-regular ZIP entry '%s' (POSIX mode 0%o) is not allowed.", $rawName, $posixMode)
                        );
                    }
                }

                $isDir = str_ends_with($rawName, '/');
                if ($isDir) {
                    $dirCandidate = rtrim($rawName, '/');
                    if ($dirCandidate === '') {
                        continue;
                    }
                    $normalizedDir = $this->validateZipEntryOrThrow($dirCandidate);
                    $dirSegments = explode('/', $normalizedDir);
                    if ($this->isMacosMetadataSegments($dirSegments)) {
                        $skippedMacos[] = $normalizedDir . '/';
                        continue;
                    }
                    if ($this->isPapiHostFormsDirSegments($dirSegments)) {
                        continue;
                    }
                    if ($this->hasDotSegment($dirSegments)) {
                        $skippedDotfiles[] = $normalizedDir . '/';
                        continue;
                    }
                    $this->ensureFolderEntries($folders, $dirSegments);
                    $topLevelDirs[$dirSegments[0]] = true;
                    continue;
                }

                $normalizedEntry = $this->validateZipEntryOrThrow($rawName);
                if (isset($seenFileEntries[$normalizedEntry])) {
                    throw new \InvalidArgumentException(
                        sprintf("ZIP archive contains duplicate entry path '%s'.", $normalizedEntry)
                    );
                }
                $seenFileEntries[$normalizedEntry] = true;

                $entrySize = (int) ($stat['size'] ?? 0);
                if ($entrySize < 0) {
                    throw new \InvalidArgumentException(
                        sprintf("ZIP entry '%s' reported an invalid negative size.", $normalizedEntry)
                    );
                }
                if ($entrySize > $this->maxSingleFileBytes) {
                    throw new \InvalidArgumentException(
                        sprintf(
                            "ZIP entry '%s' (%d bytes) exceeds maximum single file size (%d bytes).",
                            $normalizedEntry,
                            $entrySize,
                            $this->maxSingleFileBytes
                        )
                    );
                }

                $totalUncompressedBytes += $entrySize;
                if ($totalUncompressedBytes > $this->maxUncompressedBytes) {
                    throw new \InvalidArgumentException(
                        sprintf(
                            'ZIP archive uncompressed size exceeds maximum allowed ceiling (%d bytes).',
                            $this->maxUncompressedBytes
                        )
                    );
                }

                $segments = explode('/', $normalizedEntry);
                if ($this->isMacosMetadataSegments($segments)) {
                    $skippedMacos[] = $normalizedEntry;
                    continue;
                }

                $fileName = $segments[count($segments) - 1];
                if ($this->isForbiddenExecutableOrConfigFile($fileName)) {
                    $skippedExecutables[] = $normalizedEntry;
                    continue;
                }

                $formMatch = $this->matchPapiHostFormEntry($segments);
                if ($formMatch !== null) {
                    $detectedForms[] = $this->inspectDetectedFormEntry(
                        $zip,
                        $i,
                        $normalizedEntry,
                        $formMatch['id'],
                        $formMatch['docroot'],
                        $entrySize
                    );
                    continue;
                }

                if ($this->hasDotSegment($segments)) {
                    $skippedDotfiles[] = $normalizedEntry;
                    continue;
                }

                $servableFileCount++;
                $servableBytes += $entrySize;

                $dirSegments = array_slice($segments, 0, -1);
                if ($dirSegments !== []) {
                    $topLevelDirs[$dirSegments[0]] = true;
                }

                $this->ensureFolderEntries($folders, $dirSegments);

                $directFolder = $dirSegments === [] ? '' : implode('/', $dirSegments);
                $lowerFile = strtolower($fileName);
                if ($lowerFile === 'index.html' || $lowerFile === 'index.htm') {
                    $folders[$directFolder]['has_index_html'] = true;
                }
                $folders[$directFolder]['direct_files']++;
                if (count($folders[$directFolder]['sample_files']) < 5) {
                    $folders[$directFolder]['sample_files'][] = $fileName;
                }

                // Roll up total_files and total_bytes across this folder and every ancestor up to root ""
                $folders['']['total_files']++;
                $folders['']['total_bytes'] += $entrySize;

                $prefix = '';
                foreach ($dirSegments as $seg) {
                    $prefix = $prefix === '' ? $seg : ($prefix . '/' . $seg);
                    $folders[$prefix]['total_files']++;
                    $folders[$prefix]['total_bytes'] += $entrySize;
                }
            }
        } finally {
            $zip->close();
        }

        // Sort folders deterministically: root first, then by depth and path
        $folderList = array_values($folders);
        usort($folderList, static function (array $a, array $b): int {
            if ($a['depth'] !== $b['depth']) {
                return $a['depth'] <=> $b['depth'];
            }
            return strcmp($a['path'], $b['path']);
        });

        // Resolve optional suggested subpath hint (e.g. from GitHub /tree/<branch>/<subpath>)
        $matchedSubpathFolder = null;
        if ($normalizedSuggestedSub !== null) {
            if (isset($folders[$normalizedSuggestedSub]) && $folders[$normalizedSuggestedSub]['total_files'] > 0) {
                $matchedSubpathFolder = $normalizedSuggestedSub;
            } elseif (count($topLevelDirs) === 1 && $folders['']['direct_files'] === 0) {
                $wrapper = array_key_first($topLevelDirs);
                $wrappedPath = $wrapper . '/' . $normalizedSuggestedSub;
                if (isset($folders[$wrappedPath]) && $folders[$wrappedPath]['total_files'] > 0) {
                    $matchedSubpathFolder = $wrappedPath;
                }
            }
        }

        $candidateDocroots = array_values(array_filter(
            $folderList,
            static fn(array $folder): bool => $folder['has_index_html'] === true
        ));

        usort($candidateDocroots, static function (array $a, array $b) use ($matchedSubpathFolder): int {
            if ($matchedSubpathFolder !== null) {
                if ($a['path'] === $matchedSubpathFolder && $b['path'] !== $matchedSubpathFolder) {
                    return -1;
                }
                if ($b['path'] === $matchedSubpathFolder && $a['path'] !== $matchedSubpathFolder) {
                    return 1;
                }
            }

            $aPref = self::preferredFolderRank($a['path']);
            $bPref = self::preferredFolderRank($b['path']);
            if ($aPref !== $bPref) {
                return $aPref <=> $bPref;
            }

            if ($a['depth'] !== $b['depth']) {
                return $a['depth'] <=> $b['depth'];
            }

            return strcmp($a['path'], $b['path']);
        });

        $suggestedDocroot = '';
        if ($matchedSubpathFolder !== null) {
            $suggestedDocroot = $matchedSubpathFolder;
        } elseif ($candidateDocroots !== []) {
            $suggestedDocroot = $candidateDocroots[0]['path'];
        } elseif (count($topLevelDirs) === 1 && $folders['']['direct_files'] === 0) {
            $suggestedDocroot = (string) array_key_first($topLevelDirs);
        }

        $warnings = [];
        if ($skippedExecutables !== []) {
            $warnings[] = sprintf(
                'Skipped %d executable or server-config file(s) (static files only): %s%s',
                count($skippedExecutables),
                implode(', ', array_slice($skippedExecutables, 0, 5)),
                count($skippedExecutables) > 5 ? ' ...' : ''
            );
        }
        if ($skippedDotfiles !== []) {
            $warnings[] = sprintf(
                'Skipped %d hidden dotfile/dot-directory entry(ies).',
                count($skippedDotfiles)
            );
        }
        if ($skippedMacos !== []) {
            $warnings[] = sprintf(
                'Ignored %d macOS __MACOSX metadata entry(ies).',
                count($skippedMacos)
            );
        }
        if ($servableFileCount === 0) {
            $warnings[] = 'No servable static files were found in this archive.';
        }

        $selectedInfo = null;
        if ($normalizedSelected !== null) {
            $selectedInfo = $folders[$normalizedSelected] ?? null;
        }

        usort($detectedForms, static function (array $a, array $b): int {
            $cmpDoc = strcmp((string) ($a['docroot'] ?? ''), (string) ($b['docroot'] ?? ''));
            if ($cmpDoc !== 0) {
                return $cmpDoc;
            }
            return strcmp((string) ($a['id'] ?? ''), (string) ($b['id'] ?? ''));
        });

        return [
            'total_entries' => $totalEntries,
            'servable_files' => $servableFileCount,
            'servable_bytes' => $servableBytes,
            'total_uncompressed_bytes' => $totalUncompressedBytes,
            'folders' => $folderList,
            'candidate_docroots' => array_map(static fn(array $f): string => $f['path'], $candidateDocroots),
            'suggested_docroot' => $suggestedDocroot,
            'selected_docroot' => $normalizedSelected,
            'selected_docroot_info' => $selectedInfo,
            'warnings' => $warnings,
            'skipped_executables' => array_slice($skippedExecutables, 0, 25),
            'skipped_executables_count' => count($skippedExecutables),
            'skipped_dotfiles_count' => count($skippedDotfiles),
            'skipped_macos_count' => count($skippedMacos),
            'detected_forms' => $detectedForms,
            'detected_forms_count' => count($detectedForms),
        ];
    }

    /**
     * Normalizes and strictly validates a relative `zip_docroot` path.
     * Returns `""` for the archive root or `"folder/sub"` with no leading/trailing slashes.
     *
     * @throws \InvalidArgumentException
     */
    public function normalizeDocroot(string $rawDocroot): string
    {
        $trimmed = trim($rawDocroot);
        if ($trimmed === '' || $trimmed === '/' || $trimmed === '.') {
            return '';
        }

        if (strlen($trimmed) > 512 || str_contains($trimmed, "\0") || preg_match(self::CONTROL_CHAR_REGEX, $trimmed) === 1) {
            throw new \InvalidArgumentException('zip_docroot exceeds maximum length or contains invalid control characters.');
        }

        if (str_contains($trimmed, '\\')) {
            throw new \InvalidArgumentException('zip_docroot must use forward slashes (/) only.');
        }

        if (preg_match('/^[a-zA-Z]:/', $trimmed) === 1) {
            throw new \InvalidArgumentException('zip_docroot must not contain a drive letter prefix.');
        }

        $stripped = trim($trimmed, '/');
        if ($stripped === '' || $stripped === '.') {
            return '';
        }

        $segments = explode('/', $stripped);
        $clean = [];
        foreach ($segments as $segment) {
            if ($segment === '' || $segment === '.' || $segment === '..') {
                throw new \InvalidArgumentException('zip_docroot must not contain empty or traversal segments.');
            }
            if (str_starts_with($segment, '.')) {
                throw new \InvalidArgumentException('zip_docroot must not reference hidden dotfiles or dot-directories.');
            }
            if ($segment === '__MACOSX') {
                throw new \InvalidArgumentException('zip_docroot cannot point to __MACOSX metadata.');
            }
            $clean[] = $segment;
        }

        return implode('/', $clean);
    }

    /**
     * Validates a completed staged upload + selected `zip_docroot`, then atomically publishes
     * the archive to `storage/domains/<host>/site.zip` and cleans up staging artifacts.
     *
     * @return array{
     *     host: string,
     *     zip_path: string,
     *     zip_docroot: string,
     *     zip_sha256: string,
     *     zip_size_bytes: int,
     *     zip_file_count: int,
     *     zip_source_type: string,
     *     zip_source_url: ?string,
     *     has_index_html: bool,
     *     warnings: string[]
     * }
     */
    public function publishStagedZip(
        string $host,
        string $rawUploadId,
        string $rawDocroot = '',
        ?string $overrideSourceType = null,
        ?string $overrideSourceUrl = null
    ): array {
        $this->assertZipExtensionAvailable();
        $safeHost = $this->sanitizeHostOrThrow($host);
        $uploadId = $this->validateUploadId($rawUploadId);
        $docroot = $this->normalizeDocroot($rawDocroot);

        $staged = $this->loadCompletedStagedUpload($uploadId);
        $stagedZipPath = $staged['zip_path'];
        $stagedMetaPath = $staged['meta_path'];

        $inspection = $this->inspectZipFolders($stagedZipPath, $docroot);
        $selectedInfo = $inspection['selected_docroot_info'];
        if (!is_array($selectedInfo)) {
            throw new \InvalidArgumentException(
                sprintf("Selected document root '%s' does not exist in the ZIP archive.", $docroot === '' ? '/' : $docroot)
            );
        }
        if ((int) ($selectedInfo['total_files'] ?? 0) < 1) {
            throw new \InvalidArgumentException(
                sprintf("Selected document root '%s' contains no servable static files.", $docroot === '' ? '/' : $docroot)
            );
        }

        $realBase = $this->ensureBaseDomainsDir();
        $hostDir = $realBase . DIRECTORY_SEPARATOR . $safeHost;
        if (!is_dir($hostDir)) {
            if (is_link($hostDir)) {
                throw new \RuntimeException('Domain storage directory must not be a symbolic link.');
            }
            if (!@mkdir($hostDir, 0750, true) && !is_dir($hostDir)) {
                throw new \RuntimeException(sprintf("Failed to create domain storage directory for '%s'.", $safeHost));
            }
        }

        $realHostDir = realpath($hostDir);
        if ($realHostDir === false || !str_starts_with($realHostDir, $realBase . DIRECTORY_SEPARATOR)) {
            throw new \RuntimeException('Domain storage directory failed confinement verification.');
        }

        $targetZip = $realHostDir . DIRECTORY_SEPARATOR . 'site.zip';
        if (is_link($targetZip)) {
            throw new \RuntimeException('Target site.zip path must not be a symbolic link.');
        }

        $zipSha256 = (string) hash_file('sha256', $stagedZipPath);
        $zipSizeBytes = (int) (@filesize($stagedZipPath) ?: 0);

        $tmpTarget = $realHostDir . DIRECTORY_SEPARATOR . '.site.' . bin2hex(random_bytes(8)) . '.tmp';
        $movedToTmp = @rename($stagedZipPath, $tmpTarget);
        if (!$movedToTmp) {
            if (!@copy($stagedZipPath, $tmpTarget)) {
                @unlink($tmpTarget);
                throw new \RuntimeException('Failed to stage site.zip inside domain directory.');
            }
            @unlink($stagedZipPath);
        }

        @chmod($tmpTarget, 0640);
        if (!@rename($tmpTarget, $targetZip)) {
            @unlink($tmpTarget);
            throw new \RuntimeException('Failed to atomically publish domain site.zip.');
        }

        @unlink($stagedMetaPath);
        clearstatcache(true, $targetZip);

        $sourceType = $overrideSourceType !== null && in_array($overrideSourceType, DomainRecord::ALLOWED_ZIP_SOURCE_TYPES, true)
            ? $overrideSourceType
            : (string) ($staged['meta']['source_type'] ?? DomainRecord::ZIP_SOURCE_UPLOAD);
        if (!in_array($sourceType, DomainRecord::ALLOWED_ZIP_SOURCE_TYPES, true)) {
            $sourceType = DomainRecord::ZIP_SOURCE_UPLOAD;
        }

        $rawSourceUrl = $overrideSourceUrl ?? (is_string($staged['meta']['source_url'] ?? null) ? $staged['meta']['source_url'] : null);
        $sourceUrl = ($sourceType === DomainRecord::ZIP_SOURCE_UPLOAD || $rawSourceUrl === null || trim($rawSourceUrl) === '')
            ? null
            : $this->sanitizePersistedSourceUrl($rawSourceUrl);

        return [
            'host' => $safeHost,
            'zip_path' => $targetZip,
            'zip_docroot' => $docroot,
            'zip_sha256' => $zipSha256,
            'zip_size_bytes' => $zipSizeBytes,
            'zip_file_count' => (int) ($selectedInfo['total_files'] ?? 0),
            'zip_source_type' => $sourceType,
            'zip_source_url' => $sourceUrl,
            'has_index_html' => (bool) ($selectedInfo['has_index_html'] ?? false),
            'warnings' => is_array($inspection['warnings'] ?? null) ? $inspection['warnings'] : [],
        ];
    }

    /**
     * Removes a domain's stored `site.zip` archive and cleans up its directory if empty.
     */
    public function deleteSiteZip(string $host): void
    {
        $safeHost = $this->sanitizeHostOrThrow($host);
        $path = $this->domainsStorageDir
            . DIRECTORY_SEPARATOR . $safeHost
            . DIRECTORY_SEPARATOR . 'site.zip';

        clearstatcache(true, $path);
        if (is_file($path) && !is_link($path)) {
            $realBase = realpath($this->domainsStorageDir);
            $realFile = realpath($path);
            if ($realBase !== false && $realFile !== false && str_starts_with($realFile, $realBase . DIRECTORY_SEPARATOR)) {
                @unlink($realFile);
            }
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
     * Validates a staged `upload_id` strictly against `^dzip_[a-f0-9]{16}$`.
     */
    public function validateUploadId(string $rawUploadId): string
    {
        $trimmed = trim($rawUploadId);
        if (preg_match(self::UPLOAD_ID_REGEX, $trimmed) !== 1) {
            throw new \InvalidArgumentException('Invalid staged upload_id format.');
        }

        return $trimmed;
    }

    /**
     * Downloads a remote HTTPS ZIP URL with manual per-hop SSRF validation, optional host allowlist
     * enforcement, IP pinning via `CURLOPT_RESOLVE`, and streaming byte cap enforcement.
     *
     * @param string[] $blockedHosts
     * @param (callable(string): string[])|null $dnsResolver
     * @param (callable(string, string, int, string, string, int): array{status: int, headers: array<string, string>, bytes_written: int})|null $httpFetcher
     * @return array{final_url: string, size_bytes: int, redirects: int}
     */
    private function downloadSafeZipToFile(
        string $initialUrl,
        string $destZipPath,
        array $blockedHosts,
        ?callable $dnsResolver,
        ?callable $httpFetcher
    ): array {
        if ($httpFetcher === null && !function_exists('curl_init')) {
            throw new \RuntimeException('The PHP cURL extension is required to fetch remote ZIP URLs.');
        }

        $currentUrl = $initialUrl;
        $redirects = 0;

        while (true) {
            $resolved = ProxySecurityGuard::resolveAndValidateTarget($currentUrl, $blockedHosts, $dnsResolver);
            if ($resolved['scheme'] !== 'https') {
                throw new \InvalidArgumentException('Remote ZIP download redirects must stay on https://.');
            }
            if ($resolved['port'] !== 443) {
                throw new \InvalidArgumentException('Remote ZIP download redirects must use port 443.');
            }

            $this->assertAllowedZipHost($resolved['host']);

            $tmpPartPath = dirname($destZipPath) . DIRECTORY_SEPARATOR . '.fetch_' . bin2hex(random_bytes(8)) . '.tmp';

            if ($httpFetcher !== null) {
                $response = $httpFetcher(
                    $currentUrl,
                    $resolved['host'],
                    $resolved['port'],
                    $resolved['pinned_ip'],
                    $tmpPartPath,
                    $this->maxZipBytes
                );
                $status = (int) ($response['status'] ?? 0);
                $rawHeaders = is_array($response['headers'] ?? null) ? $response['headers'] : [];
                $headers = array_change_key_case($rawHeaders, CASE_LOWER);
                $bytesWritten = (int) ($response['bytes_written'] ?? 0);
            } else {
                $response = $this->executePinnedCurlDownload(
                    $currentUrl,
                    $resolved['host'],
                    $resolved['port'],
                    $resolved['pinned_ip'],
                    $tmpPartPath
                );
                $status = $response['status'];
                $headers = $response['headers'];
                $bytesWritten = $response['bytes_written'];
            }

            if (in_array($status, [301, 302, 303, 307, 308], true)) {
                @unlink($tmpPartPath);
                $location = trim((string) ($headers['location'] ?? ''));
                if ($location === '') {
                    throw new \RuntimeException(sprintf('Remote ZIP server returned HTTP %d without a Location header.', $status));
                }
                if ($redirects >= self::MAX_URL_REDIRECTS) {
                    throw new \RuntimeException(sprintf('Remote ZIP download exceeded maximum redirects (%d).', self::MAX_URL_REDIRECTS));
                }

                $currentUrl = $this->resolveRedirectUrl($currentUrl, $location);
                $redirects++;
                continue;
            }

            if ($status < 200 || $status >= 300) {
                @unlink($tmpPartPath);
                throw new \RuntimeException(sprintf('Remote ZIP download failed with HTTP %d.', $status));
            }

            if ($bytesWritten <= 0 || !is_file($tmpPartPath)) {
                @unlink($tmpPartPath);
                throw new \InvalidArgumentException('Remote ZIP download returned an empty body.');
            }

            if ($bytesWritten > $this->maxZipBytes) {
                @unlink($tmpPartPath);
                throw new \InvalidArgumentException(
                    sprintf('Remote ZIP archive exceeds maximum allowed size (%d bytes).', $this->maxZipBytes)
                );
            }

            @chmod($tmpPartPath, 0640);
            if (!@rename($tmpPartPath, $destZipPath)) {
                @unlink($tmpPartPath);
                throw new \RuntimeException('Failed to finalize downloaded staged ZIP archive.');
            }

            return [
                'final_url' => $this->sanitizePersistedSourceUrl($currentUrl),
                'size_bytes' => $bytesWritten,
                'redirects' => $redirects,
            ];
        }
    }

    /**
     * @return array{status: int, headers: array<string, string>, bytes_written: int}
     */
    private function executePinnedCurlDownload(
        string $url,
        string $host,
        int $port,
        string $pinnedIp,
        string $tmpFilePath
    ): array {
        $fp = @fopen($tmpFilePath, 'wb');
        if (!is_resource($fp)) {
            throw new \RuntimeException('Unable to open temporary staging file for remote ZIP download.');
        }

        $headers = [];
        $bytesWritten = 0;
        $overflowed = false;
        $maxBytes = $this->maxZipBytes;

        $ch = curl_init($url);
        if ($ch === false) {
            @fclose($fp);
            @unlink($tmpFilePath);
            throw new \RuntimeException('Failed to initialize cURL session.');
        }

        $resolveEntry = sprintf(
            '%s:%d:%s',
            $host,
            $port,
            str_contains($pinnedIp, ':') ? ('[' . $pinnedIp . ']') : $pinnedIp
        );

        $curlOptions = [
            CURLOPT_RETURNTRANSFER => false,
            CURLOPT_FOLLOWLOCATION => false,
            CURLOPT_MAXREDIRS => 0,
            CURLOPT_CONNECTTIMEOUT => 10,
            CURLOPT_TIMEOUT => 45,
            CURLOPT_SSL_VERIFYPEER => true,
            CURLOPT_SSL_VERIFYHOST => 2,
            CURLOPT_USERAGENT => 'PapiHost-DomainZipFetcher/2.0',
            CURLOPT_HTTPHEADER => ['Accept: application/zip, application/octet-stream, */*;q=0.8'],
            CURLOPT_RESOLVE => [$resolveEntry],
            CURLOPT_HEADERFUNCTION => static function ($curl, string $headerLine) use (&$headers): int {
                $len = strlen($headerLine);
                $colonPos = strpos($headerLine, ':');
                if ($colonPos !== false) {
                    $name = strtolower(trim(substr($headerLine, 0, $colonPos)));
                    $val = trim(substr($headerLine, $colonPos + 1));
                    if ($name !== '') {
                        $headers[$name] = $val;
                    }
                }
                return $len;
            },
            CURLOPT_WRITEFUNCTION => static function ($curl, string $chunk) use ($fp, &$bytesWritten, &$overflowed, $maxBytes): int {
                $chunkLen = strlen($chunk);
                if ($chunkLen === 0) {
                    return 0;
                }
                if (($bytesWritten + $chunkLen) > $maxBytes) {
                    $overflowed = true;
                    return 0; // Aborts cURL transfer immediately
                }
                $written = fwrite($fp, $chunk);
                if ($written === false || $written !== $chunkLen) {
                    return 0;
                }
                $bytesWritten += $written;
                return $written;
            },
        ];

        if (defined('CURLOPT_PROTOCOLS_STR')) {
            $curlOptions[CURLOPT_PROTOCOLS_STR] = 'https';
            $curlOptions[CURLOPT_REDIR_PROTOCOLS_STR] = 'https';
        } elseif (defined('CURLPROTO_HTTPS')) {
            $curlOptions[CURLOPT_PROTOCOLS] = CURLPROTO_HTTPS;
            $curlOptions[CURLOPT_REDIR_PROTOCOLS] = CURLPROTO_HTTPS;
        }

        curl_setopt_array($ch, $curlOptions);

        $ok = curl_exec($ch);
        $curlErrno = curl_errno($ch);
        $curlError = curl_error($ch);
        $status = (int) curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
        curl_close($ch);
        @fclose($fp);

        if ($overflowed) {
            @unlink($tmpFilePath);
            throw new \InvalidArgumentException(
                sprintf('Remote ZIP archive exceeds maximum allowed size (%d bytes).', $this->maxZipBytes)
            );
        }

        if ($ok === false) {
            @unlink($tmpFilePath);
            throw new \RuntimeException(
                sprintf('Remote ZIP download cURL error (%d): %s', $curlErrno, $curlError !== '' ? $curlError : 'unknown error')
            );
        }

        return [
            'status' => $status,
            'headers' => $headers,
            'bytes_written' => $bytesWritten,
        ];
    }

    private function assertAllowedZipHost(string $host): void
    {
        if ($this->allowedZipHosts === []) {
            return;
        }

        $lowerHost = strtolower($host);
        foreach ($this->allowedZipHosts as $pattern) {
            if ($pattern === $lowerHost) {
                return;
            }
            if (str_starts_with($pattern, '*.')) {
                $suffix = substr($pattern, 1); // ".example.com"
                if ($suffix !== '.' && str_ends_with($lowerHost, $suffix)) {
                    return;
                }
            }
        }

        throw new \InvalidArgumentException(
            sprintf("Remote ZIP host '%s' is not in the configured domains_manager.allowed_zip_hosts allowlist.", $lowerHost)
        );
    }

    private function resolveRedirectUrl(string $baseUrl, string $location): string
    {
        $trimmed = trim($location);
        if ($trimmed === '' || preg_match(self::CONTROL_CHAR_REGEX, $trimmed) === 1) {
            throw new \InvalidArgumentException('Invalid redirect Location header.');
        }

        if (preg_match('/^https:\/\//i', $trimmed) === 1) {
            return $trimmed;
        }

        if (preg_match('/^[a-z][a-z0-9+.-]*:/i', $trimmed) === 1) {
            throw new \InvalidArgumentException('Remote ZIP download redirects must stay on https://.');
        }

        $baseParts = parse_url($baseUrl);
        if (!is_array($baseParts) || empty($baseParts['scheme']) || empty($baseParts['host'])) {
            throw new \RuntimeException('Unable to resolve relative redirect URL.');
        }

        $scheme = strtolower((string) $baseParts['scheme']);
        $host = strtolower((string) $baseParts['host']);
        $port = isset($baseParts['port']) ? ':' . (int) $baseParts['port'] : '';

        if (str_starts_with($trimmed, '//')) {
            return $scheme . ':' . $trimmed;
        }

        if (str_starts_with($trimmed, '/')) {
            return $scheme . '://' . $host . $port . $trimmed;
        }

        $basePath = (string) ($baseParts['path'] ?? '/');
        $dir = substr($basePath, 0, (int) strrpos($basePath, '/') + 1);
        return $scheme . '://' . $host . $port . $dir . $trimmed;
    }

    /**
     * Builds ordered GitHub archive URL candidates for a branch, tag, or commit ref.
     *
     * @return string[]
     */
    private function buildGitHubRefArchiveUrls(string $repoBase, string $ref): array
    {
        $encodedRef = $this->encodePathSegments($ref);
        // 7-40 hex characters looks like a commit SHA -> try direct archive/<sha>.zip first
        if (preg_match('/^[a-f0-9]{7,40}$/iD', $ref) === 1) {
            return [
                $repoBase . '/archive/' . $encodedRef . '.zip',
                $repoBase . '/archive/refs/heads/' . $encodedRef . '.zip',
                $repoBase . '/archive/refs/tags/' . $encodedRef . '.zip',
            ];
        }

        return [
            $repoBase . '/archive/refs/heads/' . $encodedRef . '.zip',
            $repoBase . '/archive/refs/tags/' . $encodedRef . '.zip',
        ];
    }

    private function encodePathSegments(string $path): string
    {
        $segments = explode('/', trim($path, '/'));
        return implode('/', array_map('rawurlencode', $segments));
    }

    /**
     * Strips credentials and sensitive query parameters (e.g. presigned signatures/tokens)
     * before persisting `zip_source_url` in SQLite or returning metadata.
     */
    private function sanitizePersistedSourceUrl(string $rawUrl): string
    {
        $parts = parse_url(trim($rawUrl));
        if (!is_array($parts) || empty($parts['scheme']) || empty($parts['host'])) {
            return trim($rawUrl);
        }

        $scheme = strtolower((string) $parts['scheme']);
        $host = strtolower((string) $parts['host']);
        $port = isset($parts['port']) ? (int) $parts['port'] : 443;
        $path = (string) ($parts['path'] ?? '');

        $cleanQuery = '';
        if (isset($parts['query']) && is_string($parts['query']) && $parts['query'] !== '') {
            parse_str($parts['query'], $queryParams);
            if (is_array($queryParams)) {
                $filtered = [];
                foreach ($queryParams as $k => $v) {
                    $lowerKey = strtolower((string) $k);
                    if (in_array($lowerKey, self::SENSITIVE_QUERY_KEYS, true)) {
                        continue;
                    }
                    $filtered[$k] = $v;
                }
                if ($filtered !== []) {
                    $cleanQuery = '?' . http_build_query($filtered);
                }
            }
        }

        $authority = str_contains($host, ':') ? ('[' . $host . ']') : $host;
        if ($port !== 443) {
            $authority .= ':' . $port;
        }

        return $scheme . '://' . $authority . $path . $cleanQuery;
    }

    /**
     * @return array{zip_path: string, meta_path: string, meta: array<string, mixed>}
     */
    private function loadCompletedStagedUpload(string $uploadId): array
    {
        $stageDir = $this->ensureStagingDir();
        $zipPath = $stageDir . DIRECTORY_SEPARATOR . $uploadId . '.zip';
        $metaPath = $stageDir . DIRECTORY_SEPARATOR . $uploadId . '.json';

        clearstatcache(true, $zipPath);
        clearstatcache(true, $metaPath);

        if (is_link($zipPath) || is_link($metaPath)) {
            throw new \RuntimeException('Staged upload files must not be symbolic links.');
        }

        if (!is_file($zipPath) || !is_file($metaPath)) {
            throw new \InvalidArgumentException(
                sprintf("Staged ZIP upload '%s' was not found or has expired.", $uploadId)
            );
        }

        $decoded = json_decode((string) @file_get_contents($metaPath), true);
        if (!is_array($decoded)) {
            throw new \RuntimeException('Corrupt staged ZIP upload metadata.');
        }

        if (empty($decoded['complete'])) {
            throw new \InvalidArgumentException(
                sprintf("Staged ZIP upload '%s' is incomplete. Upload remaining chunks before inspecting or publishing.", $uploadId)
            );
        }

        return [
            'zip_path' => $this->resolveConfinedArchivePath($zipPath),
            'meta_path' => $metaPath,
            'meta' => $decoded,
        ];
    }

    private function resolveConfinedArchivePath(string $zipPath): string
    {
        $trimmed = trim($zipPath);
        if ($trimmed === '' || str_contains($trimmed, "\0") || preg_match(self::CONTROL_CHAR_REGEX, $trimmed) === 1) {
            throw new \InvalidArgumentException('ZIP archive path is invalid.');
        }
        if (is_link($trimmed)) {
            throw new \RuntimeException('ZIP archive path must not be a symbolic link.');
        }

        $realBase = realpath($this->domainsStorageDir);
        $realFile = realpath($trimmed);
        if (
            $realBase === false
            || $realFile === false
            || !is_file($realFile)
            || !is_readable($realFile)
            || !str_starts_with($realFile, $realBase . DIRECTORY_SEPARATOR)
        ) {
            throw new \InvalidArgumentException('ZIP archive does not exist or failed storage confinement verification.');
        }

        return $realFile;
    }

    private function ensureBaseDomainsDir(): string
    {
        if (!is_dir($this->domainsStorageDir)) {
            if (!@mkdir($this->domainsStorageDir, 0750, true) && !is_dir($this->domainsStorageDir)) {
                throw new \RuntimeException('Failed to create private domains storage directory.');
            }
        }

        $realBase = realpath($this->domainsStorageDir);
        if ($realBase === false || !is_dir($realBase) || is_link($this->domainsStorageDir)) {
            throw new \RuntimeException('Invalid private domains storage directory.');
        }

        return $realBase;
    }

    private function ensureStagingDir(): string
    {
        $realBase = $this->ensureBaseDomainsDir();
        $stageDir = $realBase . DIRECTORY_SEPARATOR . '_staging';

        if (!is_dir($stageDir)) {
            if (is_link($stageDir)) {
                throw new \RuntimeException('Staging directory path must not be a symbolic link.');
            }
            if (!@mkdir($stageDir, 0750, true) && !is_dir($stageDir)) {
                throw new \RuntimeException('Failed to create domains ZIP staging directory.');
            }
        }

        $realStage = realpath($stageDir);
        if ($realStage === false || !str_starts_with($realStage, $realBase . DIRECTORY_SEPARATOR)) {
            throw new \RuntimeException('ZIP staging directory failed confinement verification.');
        }

        return $realStage;
    }

    private function pruneStaleStagedUploads(string $stageDir): void
    {
        $entries = @scandir($stageDir);
        if (!is_array($entries)) {
            return;
        }

        $cutoff = time() - $this->stagedTtlSec;
        foreach ($entries as $entry) {
            if ($entry === '.' || $entry === '..') {
                continue;
            }
            $fullPath = $stageDir . DIRECTORY_SEPARATOR . $entry;
            if (is_link($fullPath) || !is_file($fullPath)) {
                continue;
            }
            $mtime = @filemtime($fullPath);
            if ($mtime !== false && $mtime < $cutoff) {
                @unlink($fullPath);
            }
        }
    }

    private function isValidZipArchiveFile(string $zipPath): bool
    {
        $zip = new ZipArchive();
        $opened = $zip->open($zipPath, ZipArchive::RDONLY);
        if ($opened !== true) {
            return false;
        }
        $zip->close();
        return true;
    }

    private function validateZipEntryOrThrow(string $rawName): string
    {
        try {
            return SafePath::normalizeZipEntry($rawName);
        } catch (CacheSecurityException $e) {
            throw new \InvalidArgumentException(
                sprintf("Unsafe ZIP entry path '%s': %s", $rawName, $e->getMessage()),
                0,
                $e
            );
        }
    }

    /**
     * @param string[] $segments
     */
    private function isMacosMetadataSegments(array $segments): bool
    {
        return isset($segments[0]) && $segments[0] === '__MACOSX';
    }

    /**
     * @param string[] $segments
     */
    private function hasDotSegment(array $segments): bool
    {
        foreach ($segments as $segment) {
            if (str_starts_with($segment, '.') || rtrim($segment, " \t.") !== $segment) {
                return true;
            }
        }
        return false;
    }

    /**
     * Recognizes `.papihost/` or `.papihost/forms/` directories at archive root or inside non-dot subfolders.
     *
     * @param string[] $segments
     */
    private function isPapiHostFormsDirSegments(array $segments): bool
    {
        $count = count($segments);
        if ($count === 0) {
            return false;
        }
        if ($segments[$count - 1] === '.papihost') {
            $prefix = array_slice($segments, 0, -1);
            return !$this->hasDotSegment($prefix);
        }
        if ($count >= 2 && $segments[$count - 2] === '.papihost' && $segments[$count - 1] === 'forms') {
            $prefix = array_slice($segments, 0, -2);
            return !$this->hasDotSegment($prefix);
        }
        return false;
    }

    /**
     * Matches `<optionalNonDotPrefix>/.papihost/forms/<slug>.json`.
     *
     * @param string[] $segments
     * @return array{id: string, docroot: string}|null
     */
    private function matchPapiHostFormEntry(array $segments): ?array
    {
        $count = count($segments);
        if ($count < 3) {
            return null;
        }
        if ($segments[$count - 3] !== '.papihost' || $segments[$count - 2] !== 'forms') {
            return null;
        }
        $prefix = array_slice($segments, 0, -3);
        if ($this->hasDotSegment($prefix)) {
            return null;
        }
        $fileName = $segments[$count - 1];
        if (preg_match('/^([a-z0-9][a-z0-9_-]{0,63})\.json$/', $fileName, $m) !== 1) {
            return null;
        }
        return [
            'id' => $m[1],
            'docroot' => implode('/', $prefix),
        ];
    }

    /**
     * Safely reads and validates a detected `.papihost/forms/<id>.json` entry during inspection.
     *
     * @return array<string, mixed>
     */
    private function inspectDetectedFormEntry(
        ZipArchive $zip,
        int $entryIndex,
        string $normalizedPath,
        string $slug,
        string $docroot,
        int $declaredSize
    ): array {
        $base = [
            'id' => $slug,
            'path' => $normalizedPath,
            'docroot' => $docroot,
            'valid' => false,
            'title' => $slug,
            'actions' => [],
            'errors' => [],
        ];

        if ($declaredSize > FormSchemaValidator::MAX_JSON_BYTES) {
            $base['errors'] = [sprintf('Form JSON exceeds maximum allowed size (%d bytes).', FormSchemaValidator::MAX_JSON_BYTES)];
            return $base;
        }

        $stream = method_exists($zip, 'getStreamIndex')
            ? $zip->getStreamIndex($entryIndex)
            : $zip->getStream($normalizedPath);
        if (!is_resource($stream)) {
            $base['errors'] = ['Unable to read form JSON stream from archive.'];
            return $base;
        }

        $raw = '';
        try {
            while (!feof($stream)) {
                $chunk = fread($stream, 8192);
                if ($chunk === false || $chunk === '') {
                    break;
                }
                $raw .= $chunk;
                if (strlen($raw) > FormSchemaValidator::MAX_JSON_BYTES) {
                    $base['errors'] = [sprintf('Form JSON exceeds maximum allowed size (%d bytes).', FormSchemaValidator::MAX_JSON_BYTES)];
                    return $base;
                }
            }
        } finally {
            @fclose($stream);
        }

        $check = FormSchemaValidator::validate($raw);
        if (!$check['valid'] || !is_array($check['normalized'])) {
            $base['errors'] = array_values(array_slice((array) $check['errors'], 0, 5));
            return $base;
        }

        $spec = $check['normalized'];
        $specId = (string) ($spec['id'] ?? '');
        if ($specId !== $slug) {
            $base['errors'] = [sprintf("Form JSON id '%s' does not match filename '%s.json'.", $specId, $slug)];
            return $base;
        }

        $base['valid'] = true;
        $base['title'] = (string) ($spec['public']['title'] ?? $slug);
        $base['fields_count'] = count((array) ($spec['public']['fields'] ?? []));
        $base['actions'] = array_values(array_map(
            static fn(array $a): string => (string) ($a['type'] ?? ''),
            (array) ($spec['private']['actions'] ?? [])
        ));
        return $base;
    }

    private function isForbiddenExecutableOrConfigFile(string $fileName): bool
    {
        $lower = strtolower($fileName);
        if (in_array($lower, self::FORBIDDEN_FILENAMES, true) || str_starts_with($lower, '.env.')) {
            return true;
        }

        // Block Apache multi-extension script execution vectors (e.g. shell.php.jpg)
        if (preg_match('/\.(?:php[0-9]?|phtml|phar|pht|phps)\./i', $lower) === 1) {
            return true;
        }

        $ext = strtolower((string) pathinfo($lower, PATHINFO_EXTENSION));
        return $ext !== '' && in_array($ext, self::FORBIDDEN_EXTENSIONS, true);
    }

    /**
     * @param array<string, array{path: string, name: string, depth: int, has_index_html: bool, direct_files: int, total_files: int, total_bytes: int, sample_files: string[]}> $folders
     * @param string[] $dirSegments
     */
    private function ensureFolderEntries(array &$folders, array $dirSegments): void
    {
        $prefix = '';
        foreach ($dirSegments as $idx => $segment) {
            $prefix = $prefix === '' ? $segment : ($prefix . '/' . $segment);
            if (!isset($folders[$prefix])) {
                $folders[$prefix] = [
                    'path' => $prefix,
                    'name' => $segment,
                    'depth' => $idx + 1,
                    'has_index_html' => false,
                    'direct_files' => 0,
                    'total_files' => 0,
                    'total_bytes' => 0,
                    'sample_files' => [],
                ];
            }
        }
    }

    private static function preferredFolderRank(string $path): int
    {
        if ($path === '') {
            return 0;
        }
        $parts = explode('/', $path);
        $leaf = strtolower($parts[count($parts) - 1]);
        $idx = array_search($leaf, self::PREFERRED_DOCROOT_NAMES, true);
        return $idx === false ? 100 : ($idx + 1);
    }

    /**
     * @param array<string, mixed> $payload
     */
    private function writeJsonAtomically(string $targetPath, array $payload): void
    {
        $dir = dirname($targetPath);
        $tmpPath = $dir . DIRECTORY_SEPARATOR . '.' . basename($targetPath) . '.' . bin2hex(random_bytes(6)) . '.tmp';
        $json = (string) json_encode($payload, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES);
        if (@file_put_contents($tmpPath, $json, LOCK_EX) === false) {
            @unlink($tmpPath);
            throw new \RuntimeException('Failed to write staged ZIP metadata.');
        }
        @chmod($tmpPath, 0640);
        if (!@rename($tmpPath, $targetPath)) {
            @unlink($tmpPath);
            throw new \RuntimeException('Failed to persist staged ZIP metadata.');
        }
    }

    private function sanitizeHostOrThrow(string $host): string
    {
        try {
            $safe = SafePath::sanitizeHost($host);
        } catch (CacheSecurityException $e) {
            throw new \InvalidArgumentException('Invalid domain host: ' . $e->getMessage(), 0, $e);
        }

        if (!str_contains($safe, '.')) {
            throw new \InvalidArgumentException('Domain host must be a fully-qualified domain name.');
        }

        return $safe;
    }

    private function assertZipExtensionAvailable(): void
    {
        if (!class_exists(ZipArchive::class)) {
            throw new \RuntimeException('PHP zip extension (ZipArchive) is required for ZIP site domains.');
        }
    }
}
