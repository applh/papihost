<?php
declare(strict_types=1);

namespace PapiHost;

use PapiHost\Core\AgentConfig;
use PapiHost\Core\SqliteConnectionFactory;
use PDO;

/**
 * SQLite-backed manager for revocable HMAC-SHA256 workspace share links and
 * scoped cross-member read-only VFS prefix grants (PapiHost v1.7.0).
 *
 * Security guarantees:
 * - Stored strictly outside public/ in `{data_dir}/workspace_shares.sqlite`
 *   using IONOS NFS-safe DELETE journal mode + busy_timeout=5000.
 * - External share URLs carry HMAC-SHA256 signatures binding share_id, owner,
 *   normalized path, expiry timestamp, and disposition (`attachment` | `inline`).
 * - Download counters (`max_downloads`) are checked and incremented atomically
 *   inside `BEGIN IMMEDIATE` transactions before bytes are streamed.
 * - Inline disposition is strictly allowlisted to static PNG, JPEG, WEBP, and PDF.
 * - Cross-member prefix grants are strictly read-only and never expose Bearer tokens.
 */
final class WorkspaceShareManager
{
    public const MIN_TTL_SECONDS = 30;
    public const MAX_TTL_SECONDS = 2592000; // 30 days
    public const DEFAULT_LINK_TTL_SECONDS = 3600;
    public const DEFAULT_GRANT_TTL_SECONDS = 86400;
    public const MAX_DOWNLOADS_CAP = 100000;
    public const MAX_LIST_LIMIT = 200;

    private readonly Security $security;
    /** @var array<string, mixed> */
    private readonly array $config;

    /**
     * @param array<string, mixed> $config
     */
    public function __construct(Security $security, array $config)
    {
        $this->security = $security;
        $this->config = $config;
    }

    /**
     * Creates a revocable HMAC download link or a scoped cross-member VFS prefix read grant.
     *
     * @param array<string, mixed> $input
     * @return array<string, mixed>
     */
    public function createShare(
        string $ownerMemberId,
        array $input,
        WorkspaceManager $workspaces,
        MemberManager $members,
        string $actor = 'mcp'
    ): array {
        if ($this->security->isReadOnly()) {
            throw new McpException(McpException::PERMISSION_DENIED, 'Host is in read_only mode. Creating shares is disabled.', [], 403);
        }

        $owner = strtolower(trim($ownerMemberId));
        if ($owner === '') {
            throw new McpException(McpException::VALIDATION_ERROR, 'owner member_id is required.');
        }

        $rawPath = trim((string) ($input['path_or_prefix'] ?? $input['path'] ?? $input['prefix'] ?? ''));
        if ($rawPath === '') {
            throw new McpException(McpException::VALIDATION_ERROR, 'path_or_prefix is required.');
        }

        $targetMemberRaw = trim((string) ($input['target_member_id'] ?? ''));
        $isMemberGrant = $targetMemberRaw !== '';
        $cleanPath = $this->normalizeSharePath($rawPath, $isMemberGrant);
        $dryRun = (bool) ($input['dry_run'] ?? false);

        $labelRaw = trim((string) ($input['label'] ?? ''));
        if (strlen($labelRaw) > 120) {
            throw new McpException(McpException::VALIDATION_ERROR, 'label must be 120 characters or fewer.');
        }
        $label = $labelRaw !== '' ? preg_replace('/[\x00-\x1F\x7F]/', '', $labelRaw) : null;

        $defaultTtl = $isMemberGrant ? self::DEFAULT_GRANT_TTL_SECONDS : self::DEFAULT_LINK_TTL_SECONDS;
        $rawTtl = isset($input['expires_in_seconds']) && is_numeric($input['expires_in_seconds'])
            ? (int) $input['expires_in_seconds']
            : (isset($input['ttl_seconds']) && is_numeric($input['ttl_seconds']) ? (int) $input['ttl_seconds'] : $defaultTtl);
        if ($rawTtl < self::MIN_TTL_SECONDS || $rawTtl > self::MAX_TTL_SECONDS) {
            throw new McpException(
                McpException::VALIDATION_ERROR,
                sprintf('expires_in_seconds must be between %d and %d.', self::MIN_TTL_SECONDS, self::MAX_TTL_SECONDS)
            );
        }

        $now = time();
        $expTs = $now + $rawTtl;
        $nowIso = gmdate('c', $now);

        $targetMemberId = null;
        $maxDownloads = null;
        $disposition = 'attachment';
        $fileStat = null;

        if ($isMemberGrant) {
            $targetMember = $members->assertActiveMember($targetMemberRaw);
            $targetMemberId = strtolower(trim((string) $targetMember['id']));
            if ($targetMemberId === $owner) {
                throw new McpException(McpException::VALIDATION_ERROR, 'target_member_id cannot be the same as the owning member_id.');
            }
            if (isset($input['max_downloads']) && $input['max_downloads'] !== null && $input['max_downloads'] !== '') {
                throw new McpException(McpException::VALIDATION_ERROR, 'max_downloads applies only to external link shares, not cross-member prefix grants.');
            }
        } else {
            $fileStat = $workspaces->statVfsFile($owner, $cleanPath);
            $mimeType = (string) ($fileStat['mime_type'] ?? 'application/octet-stream');
            $requestedDisp = isset($input['disposition']) && is_string($input['disposition'])
                ? strtolower(trim($input['disposition']))
                : 'attachment';
            $disposition = WorkspaceManager::normalizeDownloadDisposition($requestedDisp, $mimeType);

            if (isset($input['max_downloads']) && $input['max_downloads'] !== null && $input['max_downloads'] !== '') {
                if (!is_numeric($input['max_downloads'])) {
                    throw new McpException(McpException::VALIDATION_ERROR, 'max_downloads must be an integer between 1 and 100000.');
                }
                $maxDownloads = (int) $input['max_downloads'];
                if ($maxDownloads < 1 || $maxDownloads > self::MAX_DOWNLOADS_CAP) {
                    throw new McpException(McpException::VALIDATION_ERROR, 'max_downloads must be between 1 and 100000.');
                }
            }
        }

        $shareId = 'shr_' . bin2hex(random_bytes(10));
        $shareType = $isMemberGrant ? 'member_grant' : 'link';
        $urlBundle = $isMemberGrant
            ? null
            : $this->buildSignedShareUrl($shareId, $owner, $cleanPath, $expTs, $disposition);

        $record = [
            'share_id' => $shareId,
            'owner_member_id' => $owner,
            'share_type' => $shareType,
            'path_or_prefix' => $cleanPath,
            'is_prefix' => $isMemberGrant,
            'target_member_id' => $targetMemberId,
            'disposition' => $disposition,
            'label' => $label,
            'max_downloads' => $maxDownloads,
            'download_count' => 0,
            'remaining_downloads' => $maxDownloads,
            'status' => 'active',
            'created_by' => $actor,
            'created_at' => $nowIso,
            'expires_in_seconds' => $rawTtl,
            'expires_at' => gmdate('c', $expTs),
            'revoked_at' => null,
            'last_accessed_at' => null,
        ];

        if ($urlBundle !== null) {
            $record['relative_url'] = $urlBundle['relative_url'];
            $record['url'] = $urlBundle['url'];
        }
        if (is_array($fileStat)) {
            $record['size'] = (int) ($fileStat['size'] ?? 0);
            $record['sha256'] = (string) ($fileStat['sha256'] ?? '');
            $record['mime_type'] = (string) ($fileStat['mime_type'] ?? 'application/octet-stream');
        }

        if ($dryRun) {
            return [
                'dry_run' => true,
                'share' => $record,
            ];
        }

        $pdo = $this->openDb();
        $stmt = $pdo->prepare(
            'INSERT INTO workspace_shares (
                share_id, owner_member_id, share_type, path_or_prefix, is_prefix,
                target_member_id, disposition, label, max_downloads, download_count,
                created_by, created_at, expires_at, revoked_at, last_accessed_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, NULL, NULL)'
        );
        $stmt->execute([
            $shareId,
            $owner,
            $shareType,
            $cleanPath,
            $isMemberGrant ? 1 : 0,
            $targetMemberId,
            $disposition,
            $label,
            $maxDownloads,
            $actor,
            $nowIso,
            $expTs,
        ]);

        return [
            'created' => true,
            'share' => $record,
        ];
    }

    /**
     * Lists shares owned by `$memberId` and/or cross-member grants received by `$memberId`.
     *
     * @return array<string, mixed>
     */
    public function listShares(
        string $memberId,
        string $scope = 'all',
        string $statusFilter = 'active',
        int $limit = 100
    ): array {
        $member = strtolower(trim($memberId));
        if ($member === '') {
            throw new McpException(McpException::VALIDATION_ERROR, 'member_id is required.');
        }

        $cleanScope = strtolower(trim($scope));
        if (!in_array($cleanScope, ['owned', 'received', 'all'], true)) {
            throw new McpException(McpException::VALIDATION_ERROR, 'scope must be one of: owned, received, all.');
        }

        $cleanStatus = strtolower(trim($statusFilter));
        if (!in_array($cleanStatus, ['active', 'all'], true)) {
            throw new McpException(McpException::VALIDATION_ERROR, 'status must be one of: active, all.');
        }

        $limit = max(1, min(self::MAX_LIST_LIMIT, $limit));
        $now = time();

        $pdo = $this->openDb();
        $where = [];
        $params = [];

        if ($cleanScope === 'owned') {
            $where[] = 'owner_member_id = ?';
            $params[] = $member;
        } elseif ($cleanScope === 'received') {
            $where[] = 'target_member_id = ?';
            $params[] = $member;
        } else {
            $where[] = '(owner_member_id = ? OR target_member_id = ?)';
            $params[] = $member;
            $params[] = $member;
        }

        if ($cleanStatus === 'active') {
            $where[] = 'revoked_at IS NULL';
            $where[] = 'expires_at > ?';
            $params[] = $now;
            $where[] = '(max_downloads IS NULL OR download_count < max_downloads)';
        }

        $sql = 'SELECT * FROM workspace_shares WHERE ' . implode(' AND ', $where)
            . ' ORDER BY created_at DESC, share_id DESC LIMIT ?';
        $params[] = $limit;

        $stmt = $pdo->prepare($sql);
        $stmt->execute($params);
        $rows = $stmt->fetchAll(PDO::FETCH_ASSOC);

        $shares = [];
        $counts = [
            'owned_links' => 0,
            'owned_grants' => 0,
            'received_grants' => 0,
            'active' => 0,
            'revoked' => 0,
            'expired' => 0,
            'exhausted' => 0,
        ];

        foreach ($rows as $row) {
            $formatted = $this->formatShareRow($row, $now);
            $shares[] = $formatted;

            $st = (string) $formatted['status'];
            if (isset($counts[$st])) {
                $counts[$st]++;
            }
            if ($formatted['owner_member_id'] === $member) {
                if ($formatted['share_type'] === 'link') {
                    $counts['owned_links']++;
                } else {
                    $counts['owned_grants']++;
                }
            }
            if ($formatted['target_member_id'] === $member) {
                $counts['received_grants']++;
            }
        }

        return [
            'member_id' => $member,
            'scope' => $cleanScope,
            'status' => $cleanStatus,
            'count' => count($shares),
            'counts' => $counts,
            'shares' => $shares,
        ];
    }

    /**
     * Immediately revokes an owned share link or cross-member prefix grant by share_id.
     *
     * @return array<string, mixed>
     */
    public function revokeShare(
        string $memberId,
        string $shareId,
        bool $dryRun = false
    ): array {
        if ($this->security->isReadOnly()) {
            throw new McpException(McpException::PERMISSION_DENIED, 'Host is in read_only mode. Revoking shares is disabled.', [], 403);
        }

        $member = strtolower(trim($memberId));
        $cleanId = trim($shareId);
        if ($cleanId === '' || preg_match('/^shr_[a-f0-9]{12,40}$/', $cleanId) !== 1) {
            throw new McpException(McpException::VALIDATION_ERROR, 'Invalid share_id format.');
        }

        $pdo = $this->openDb();
        $stmt = $pdo->prepare('SELECT * FROM workspace_shares WHERE share_id = ?');
        $stmt->execute([$cleanId]);
        $row = $stmt->fetch(PDO::FETCH_ASSOC);

        if (!is_array($row)) {
            throw new McpException(McpException::FILE_NOT_FOUND, "Share not found: {$cleanId}", ['share_id' => $cleanId], 404);
        }

        if (strtolower((string) $row['owner_member_id']) !== $member) {
            throw new McpException(McpException::PERMISSION_DENIED, 'Only the owning workspace member can revoke this share.', ['share_id' => $cleanId], 403);
        }

        $now = time();
        $alreadyRevoked = $row['revoked_at'] !== null;

        if ($dryRun) {
            return [
                'dry_run' => true,
                'share_id' => $cleanId,
                'already_revoked' => $alreadyRevoked,
                'share' => $this->formatShareRow($row, $now),
            ];
        }

        if (!$alreadyRevoked) {
            $upd = $pdo->prepare('UPDATE workspace_shares SET revoked_at = ? WHERE share_id = ? AND owner_member_id = ?');
            $upd->execute([$now, $cleanId, $member]);
            $row['revoked_at'] = $now;
        }

        return [
            'revoked' => true,
            'already_revoked' => $alreadyRevoked,
            'share_id' => $cleanId,
            'share' => $this->formatShareRow($row, $now),
        ];
    }

    /**
     * Verifies a revocable HMAC share link and atomically consumes 1 download slot on GET requests.
     *
     * @param array<string, mixed> $query
     * @return array{ok: bool, status: int, reason?: string, disposition?: string, share_id?: string}
     */
    public function verifyAndConsumeLinkShare(
        string $ownerMemberId,
        string $entryPath,
        array $query,
        bool $consumeDownload = true
    ): array {
        $shareId = isset($query['share_id']) ? trim((string) $query['share_id']) : '';
        $exp = isset($query['exp']) ? trim((string) $query['exp']) : '';
        $sig = isset($query['sig']) ? strtolower(trim((string) $query['sig'])) : '';
        $disp = isset($query['disp']) ? strtolower(trim((string) $query['disp'])) : 'attachment';

        if ($shareId === '' || preg_match('/^shr_[a-f0-9]{12,40}$/', $shareId) !== 1) {
            return ['ok' => false, 'status' => 403, 'reason' => 'invalid_share_id'];
        }
        if ($exp === '' || !ctype_digit($exp) || $sig === '') {
            return ['ok' => false, 'status' => 403, 'reason' => 'missing_signature'];
        }
        if ($disp !== 'attachment' && $disp !== 'inline') {
            return ['ok' => false, 'status' => 403, 'reason' => 'invalid_disposition'];
        }

        $expTs = (int) $exp;
        $now = time();
        if ($expTs < $now || $expTs > $now + self::MAX_TTL_SECONDS + 86400) {
            return ['ok' => false, 'status' => 403, 'reason' => 'expired'];
        }

        $secret = $this->resolveHmacSecret();
        if ($secret === null) {
            return ['ok' => false, 'status' => 403, 'reason' => 'secret_unconfigured'];
        }

        $owner = strtolower(trim($ownerMemberId));
        $cleanPath = ltrim(str_replace('\\', '/', trim($entryPath)), '/');
        $expectedSig = $this->computeShareSignature($shareId, $owner, $cleanPath, $expTs, $disp, $secret);
        if (!hash_equals($expectedSig, $sig)) {
            return ['ok' => false, 'status' => 403, 'reason' => 'bad_signature'];
        }

        $pdo = $this->openDb();
        $pdo->exec('BEGIN IMMEDIATE');
        try {
            $stmt = $pdo->prepare('SELECT * FROM workspace_shares WHERE share_id = ?');
            $stmt->execute([$shareId]);
            $row = $stmt->fetch(PDO::FETCH_ASSOC);

            if (!is_array($row) || (string) $row['share_type'] !== 'link') {
                $pdo->exec('ROLLBACK');
                return ['ok' => false, 'status' => 403, 'reason' => 'not_found'];
            }
            if (strtolower((string) $row['owner_member_id']) !== $owner || (string) $row['path_or_prefix'] !== $cleanPath) {
                $pdo->exec('ROLLBACK');
                return ['ok' => false, 'status' => 403, 'reason' => 'path_mismatch'];
            }
            if ((string) ($row['disposition'] ?? 'attachment') !== $disp) {
                $pdo->exec('ROLLBACK');
                return ['ok' => false, 'status' => 403, 'reason' => 'disposition_mismatch'];
            }
            if ($row['revoked_at'] !== null) {
                $pdo->exec('ROLLBACK');
                return ['ok' => false, 'status' => 403, 'reason' => 'revoked'];
            }
            if ((int) $row['expires_at'] < $now) {
                $pdo->exec('ROLLBACK');
                return ['ok' => false, 'status' => 403, 'reason' => 'expired'];
            }

            $maxDownloads = $row['max_downloads'] !== null ? (int) $row['max_downloads'] : null;
            $currentCount = (int) ($row['download_count'] ?? 0);
            if ($maxDownloads !== null && $currentCount >= $maxDownloads) {
                $pdo->exec('ROLLBACK');
                return ['ok' => false, 'status' => 403, 'reason' => 'download_limit_reached'];
            }

            if ($consumeDownload) {
                $upd = $pdo->prepare(
                    'UPDATE workspace_shares
                     SET download_count = download_count + 1, last_accessed_at = ?
                     WHERE share_id = ?'
                );
                $upd->execute([gmdate('c', $now), $shareId]);
            }

            $pdo->exec('COMMIT');
            return [
                'ok' => true,
                'status' => 200,
                'disposition' => $disp,
                'share_id' => $shareId,
            ];
        } catch (\Throwable) {
            if ($pdo->inTransaction()) {
                $pdo->exec('ROLLBACK');
            }
            return ['ok' => false, 'status' => 403, 'reason' => 'store_error'];
        }
    }

    /**
     * Returns true when `$targetMemberId` holds an active, non-revoked read-only prefix grant
     * from `$ownerMemberId` covering `$virtualPath`.
     */
    public function hasCrossMemberReadGrant(string $ownerMemberId, string $targetMemberId, string $virtualPath): bool
    {
        $owner = strtolower(trim($ownerMemberId));
        $target = strtolower(trim($targetMemberId));
        if ($owner === '' || $target === '' || $owner === $target) {
            return false;
        }

        $cleanPath = trim(str_replace('\\', '/', $virtualPath), '/');
        if ($cleanPath === '' || str_contains($cleanPath, '..') || str_contains($cleanPath, "\0")) {
            return false;
        }

        $prefixes = $this->listActiveGrantPrefixes($owner, $target);
        foreach ($prefixes as $prefix) {
            if ($cleanPath === $prefix || str_starts_with($cleanPath, $prefix . '/')) {
                return true;
            }
        }

        return false;
    }

    /**
     * Returns all active, non-revoked VFS prefixes granted from `$ownerMemberId` to `$targetMemberId`.
     *
     * @return string[]
     */
    public function listActiveGrantPrefixes(string $ownerMemberId, string $targetMemberId): array
    {
        $owner = strtolower(trim($ownerMemberId));
        $target = strtolower(trim($targetMemberId));
        if ($owner === '' || $target === '' || $owner === $target) {
            return [];
        }

        $pdo = $this->openDb();
        $stmt = $pdo->prepare(
            "SELECT path_or_prefix
             FROM workspace_shares
             WHERE owner_member_id = ?
               AND target_member_id = ?
               AND share_type = 'member_grant'
               AND revoked_at IS NULL
               AND expires_at > ?
             ORDER BY path_or_prefix ASC"
        );
        $stmt->execute([$owner, $target, time()]);
        $rows = $stmt->fetchAll(PDO::FETCH_COLUMN);
        if (!is_array($rows)) {
            return [];
        }

        $prefixes = [];
        foreach ($rows as $row) {
            $clean = trim(str_replace('\\', '/', (string) $row), '/');
            if ($clean !== '' && !in_array($clean, $prefixes, true)) {
                $prefixes[] = $clean;
            }
        }

        return $prefixes;
    }

    /**
     * Asserts that `$requestingMemberId` is permitted to read `$virtualPath` inside `$ownerMemberId`'s VFS.
     */
    public function assertCrossMemberReadAllowed(string $ownerMemberId, string $requestingMemberId, string $virtualPath): void
    {
        if (!$this->hasCrossMemberReadGrant($ownerMemberId, $requestingMemberId, $virtualPath)) {
            throw new McpException(
                McpException::PERMISSION_DENIED,
                sprintf(
                    'No active cross-member read grant from "%s" to "%s" covers path "%s".',
                    strtolower(trim($ownerMemberId)),
                    strtolower(trim($requestingMemberId)),
                    $virtualPath
                ),
                ['owner_member_id' => strtolower(trim($ownerMemberId)), 'path' => $virtualPath],
                403
            );
        }
    }

    /**
     * @return array{relative_url: string, url: string}
     */
    private function buildSignedShareUrl(
        string $shareId,
        string $owner,
        string $cleanPath,
        int $expTs,
        string $disposition
    ): array {
        $secret = $this->resolveHmacSecret();
        if ($secret === null) {
            throw new McpException(McpException::INTERNAL_ERROR, 'Agent hmac_secret is not configured for revocable share links.');
        }

        $sig = $this->computeShareSignature($shareId, $owner, $cleanPath, $expTs, $disposition, $secret);
        $encodedPath = implode('/', array_map('rawurlencode', explode('/', $cleanPath)));
        $query = http_build_query([
            'share_id' => $shareId,
            'exp' => (string) $expTs,
            'disp' => $disposition,
            'sig' => $sig,
        ], '', '&', PHP_QUERY_RFC3986);

        $relativeUrl = '/workspace/' . rawurlencode($owner) . '/files/' . $encodedPath . '?' . $query;
        $scheme = (!empty($_SERVER['HTTPS']) && strtolower((string) $_SERVER['HTTPS']) !== 'off') ? 'https' : 'http';
        if (!empty($_SERVER['HTTP_X_FORWARDED_PROTO'])) {
            $proto = strtolower(trim(explode(',', (string) $_SERVER['HTTP_X_FORWARDED_PROTO'])[0]));
            if ($proto === 'https' || $proto === 'http') {
                $scheme = $proto;
            }
        }
        $host = trim((string) ($_SERVER['HTTP_HOST'] ?? ''));
        $fullUrl = $host !== '' ? ($scheme . '://' . $host . $relativeUrl) : $relativeUrl;

        return [
            'relative_url' => $relativeUrl,
            'url' => $fullUrl,
        ];
    }

    private function computeShareSignature(
        string $shareId,
        string $owner,
        string $cleanPath,
        int $expTs,
        string $disposition,
        string $secret
    ): string {
        $canonical = "vfs-share\n{$shareId}\n{$owner}\n{$cleanPath}\n{$expTs}\n{$disposition}";
        return hash_hmac('sha256', $canonical, $secret);
    }

    private function resolveHmacSecret(): ?string
    {
        $secret = (string) ($this->config['hmac_secret'] ?? '');
        if ($secret === '' || str_starts_with($secret, 'REPLACE_WITH_')) {
            return null;
        }
        return $secret;
    }

    private function normalizeSharePath(string $rawPath, bool $isPrefix): string
    {
        $normalized = str_replace('\\', '/', trim($rawPath));
        $normalized = trim($normalized, '/');
        if ($normalized === '' || str_contains($normalized, "\0")) {
            throw new McpException(McpException::VALIDATION_ERROR, 'path_or_prefix cannot be empty.');
        }

        $segments = explode('/', $normalized);
        $cleanSegments = [];
        foreach ($segments as $seg) {
            if ($seg === '' || $seg === '.' || $seg === '..') {
                throw new McpException(McpException::VALIDATION_ERROR, 'path_or_prefix contains invalid path traversal segments.');
            }
            if (preg_match('/[\x00-\x1F\x7F]/', $seg) === 1) {
                throw new McpException(McpException::VALIDATION_ERROR, 'path_or_prefix contains invalid control characters.');
            }
            $cleanSegments[] = $seg;
        }

        $clean = implode('/', $cleanSegments);
        if (strlen($clean) > 256) {
            throw new McpException(McpException::VALIDATION_ERROR, 'path_or_prefix exceeds maximum length (256 chars).');
        }

        if (!$isPrefix && str_ends_with($rawPath, '/')) {
            throw new McpException(McpException::VALIDATION_ERROR, 'External link shares must target a single file path, not a trailing-slash directory.');
        }

        return $clean;
    }

    /**
     * @param array<string, mixed> $row
     * @return array<string, mixed>
     */
    private function formatShareRow(array $row, int $now): array
    {
        $expTs = (int) ($row['expires_at'] ?? 0);
        $revokedAt = $row['revoked_at'] !== null ? (int) $row['revoked_at'] : null;
        $maxDownloads = $row['max_downloads'] !== null ? (int) $row['max_downloads'] : null;
        $downloadCount = (int) ($row['download_count'] ?? 0);

        $status = 'active';
        if ($revokedAt !== null) {
            $status = 'revoked';
        } elseif ($expTs <= $now) {
            $status = 'expired';
        } elseif ($maxDownloads !== null && $downloadCount >= $maxDownloads) {
            $status = 'exhausted';
        }

        $shareType = (string) ($row['share_type'] ?? 'link');
        $owner = strtolower((string) ($row['owner_member_id'] ?? ''));
        $path = (string) ($row['path_or_prefix'] ?? '');
        $disp = (string) ($row['disposition'] ?? 'attachment');
        $shareId = (string) ($row['share_id'] ?? '');

        $item = [
            'share_id' => $shareId,
            'owner_member_id' => $owner,
            'share_type' => $shareType,
            'path_or_prefix' => $path,
            'is_prefix' => (int) ($row['is_prefix'] ?? 0) === 1,
            'target_member_id' => $row['target_member_id'] !== null ? strtolower((string) $row['target_member_id']) : null,
            'disposition' => $disp,
            'label' => $row['label'] !== null ? (string) $row['label'] : null,
            'max_downloads' => $maxDownloads,
            'download_count' => $downloadCount,
            'remaining_downloads' => $maxDownloads !== null ? max(0, $maxDownloads - $downloadCount) : null,
            'status' => $status,
            'created_by' => (string) ($row['created_by'] ?? 'mcp'),
            'created_at' => (string) ($row['created_at'] ?? ''),
            'expires_at' => $expTs > 0 ? gmdate('c', $expTs) : null,
            'revoked_at' => $revokedAt !== null ? gmdate('c', $revokedAt) : null,
            'last_accessed_at' => $row['last_accessed_at'] !== null ? (string) $row['last_accessed_at'] : null,
        ];

        if ($shareType === 'link' && $status === 'active' && $this->resolveHmacSecret() !== null) {
            $urls = $this->buildSignedShareUrl($shareId, $owner, $path, $expTs, $disp);
            $item['relative_url'] = $urls['relative_url'];
            $item['url'] = $urls['url'];
        }

        return $item;
    }

    private function openDb(): PDO
    {
        if (!extension_loaded('pdo_sqlite')) {
            throw new McpException(McpException::INTERNAL_ERROR, 'PDO SQLite extension is required for workspace share management.');
        }

        $dataDir = AgentConfig::dataDir($this->config);
        if (!is_dir($dataDir) && !@mkdir($dataDir, 0750, true) && !is_dir($dataDir)) {
            throw new McpException(McpException::INTERNAL_ERROR, 'Unable to initialize private data directory for workspace shares.');
        }

        $dbPath = $dataDir . DIRECTORY_SEPARATOR . 'workspace_shares.sqlite';
        $pdo = SqliteConnectionFactory::open($dbPath);

        $pdo->exec(
            'CREATE TABLE IF NOT EXISTS workspace_shares (
                share_id TEXT PRIMARY KEY,
                owner_member_id TEXT NOT NULL,
                share_type TEXT NOT NULL,
                path_or_prefix TEXT NOT NULL,
                is_prefix INTEGER NOT NULL DEFAULT 0,
                target_member_id TEXT NULL,
                disposition TEXT NOT NULL DEFAULT \'attachment\',
                label TEXT NULL,
                max_downloads INTEGER NULL,
                download_count INTEGER NOT NULL DEFAULT 0,
                created_by TEXT NOT NULL,
                created_at TEXT NOT NULL,
                expires_at INTEGER NOT NULL,
                revoked_at INTEGER NULL,
                last_accessed_at TEXT NULL
            )'
        );
        $pdo->exec('CREATE INDEX IF NOT EXISTS idx_ws_shares_owner ON workspace_shares (owner_member_id, revoked_at, expires_at)');
        $pdo->exec('CREATE INDEX IF NOT EXISTS idx_ws_shares_target ON workspace_shares (target_member_id, revoked_at, expires_at)');

        return $pdo;
    }
}
