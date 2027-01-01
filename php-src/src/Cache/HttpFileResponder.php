<?php
declare(strict_types=1);

namespace PapiHost\Cache;

/**
 * Memory-safe HTTP file responder for cached BLOB and sharded disk entries.
 *
 * Features:
 * - Pure, CLI-testable RFC 9110 helpers: `matchesIfNoneMatch()`, `matchesIfModifiedSince()`,
 *   `parseByteRange()`, `isActiveContentMime()`, and `prepareResponse()`.
 * - Supports `GET` and `HEAD`, `304 Not Modified` (ETag + Last-Modified),
 *   `206 Partial Content` (single byte ranges + `If-Range`), and `416 Range Not Satisfiable`.
 * - Clears all active PHP output buffers and disables zlib output compression before streaming.
 * - Enforces strict private caching & XSS protections (`Cache-Control: private, no-cache, must-revalidate`,
 *   `Vary: Cookie, Authorization`, `X-Content-Type-Options: nosniff`, and forced
 *   `Content-Disposition: attachment` + sandbox CSP for active private MIME types unless opted in).
 * - Streams BLOB or disk files in 64 KB chunks with `connection_aborted()` checks so peak PHP
 *   memory stays bounded (< 16 MB) even on 100 MB+ files on IONOS shared hosting.
 */
final class HttpFileResponder
{
    public const STREAM_CHUNK_BYTES = 65536; // 64 KB

    private const CONTROL_CHAR_REGEX = '/[\x00-\x1F\x7F]/';
    private const MIME_TYPE_REGEX = '/^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+(?:\s*;\s*[^\x00-\x1F\x7F]+)?$/i';

    /**
     * MIME types capable of executing scripts or active browser content when rendered inline.
     *
     * @var array<string, true>
     */
    private const ACTIVE_CONTENT_MIMES = [
        'text/html' => true,
        'application/xhtml+xml' => true,
        'image/svg+xml' => true,
        'application/javascript' => true,
        'text/javascript' => true,
        'application/x-javascript' => true,
        'application/ecmascript' => true,
        'text/ecmascript' => true,
        'text/xml' => true,
        'application/xml' => true,
        'text/xsl' => true,
        'application/mathml+xml' => true,
        'application/x-httpd-php' => true,
        'application/x-shockwave-flash' => true,
        'multipart/related' => true,
        'message/rfc822' => true,
    ];

    /**
     * Static media types safe for opt-in sandboxed inline previews (PapiHost v1.7.0).
     *
     * @var array<string, true>
     */
    private const SAFE_INLINE_PREVIEW_MIMES = [
        'image/png' => true,
        'image/jpeg' => true,
        'image/webp' => true,
        'application/pdf' => true,
    ];

    private readonly CacheStore $store;
    private readonly CacheConfig $config;

    /** @var (\Closure(): int)|null */
    private readonly ?\Closure $clock;

    /**
     * @param (callable(): int)|null $clock Optional Unix timestamp provider for deterministic tests.
     */
    public function __construct(CacheStore $store, ?CacheConfig $config = null, ?callable $clock = null)
    {
        $this->store = $store;
        $this->config = $config ?? $store->config();
        $this->clock = $clock !== null ? \Closure::fromCallable($clock) : null;
    }

    /**
     * Evaluates an HTTP `If-None-Match` header against an entry's ETag using
     * RFC 9110 weak comparison (supports strong tags, `W/` weak tags, comma lists, and `*`).
     */
    public static function matchesIfNoneMatch(?string $header, string $etag): bool
    {
        if ($header === null || $etag === '') {
            return false;
        }

        if (preg_match(self::CONTROL_CHAR_REGEX, $header) === 1 || preg_match(self::CONTROL_CHAR_REGEX, $etag) === 1) {
            return false;
        }

        $trimmedHeader = trim($header);
        if ($trimmedHeader === '') {
            return false;
        }

        $normalizedEtag = self::normalizeEtag($etag);
        $entryOpaque = self::extractOpaqueEtag($normalizedEtag);
        if ($entryOpaque === null) {
            return false;
        }

        if ($trimmedHeader === '*') {
            return true;
        }

        foreach (self::splitHeaderList($trimmedHeader) as $token) {
            $candidate = trim($token);
            if ($candidate === '') {
                continue;
            }
            if ($candidate === '*') {
                return true;
            }
            if (preg_match('/^(?:W\/)?"((?:[^"\\\\]|\\\\.)*)"$/D', $candidate, $matches) === 1) {
                if (hash_equals($entryOpaque, $matches[1])) {
                    return true;
                }
            }
        }

        return false;
    }

    /**
     * Evaluates an HTTP `If-Modified-Since` header against an entry's modification timestamp.
     * Returns true when the resource has NOT been modified since the client's timestamp (304).
     */
    public static function matchesIfModifiedSince(?string $header, int $lastModifiedTimestamp): bool
    {
        if ($header === null || $lastModifiedTimestamp <= 0) {
            return false;
        }

        if (preg_match(self::CONTROL_CHAR_REGEX, $header) === 1) {
            return false;
        }

        $trimmed = trim(explode(';', $header, 2)[0]);
        if ($trimmed === '') {
            return false;
        }

        $since = strtotime($trimmed);
        if ($since === false) {
            return false;
        }

        return $lastModifiedTimestamp <= $since;
    }

    /**
     * Parses a single HTTP `Range: bytes=...` header against `$totalSize`.
     *
     * Return contract:
     * - `null`: header absent, non-bytes unit, syntactically invalid, or multi-range
     *   (caller should ignore Range and serve `200 OK`).
     * - `['start' => int, 'end' => int, 'unsatisfiable' => false]`: valid inclusive byte slice
     *   for `206 Partial Content`.
     * - `['start' => null, 'end' => null, 'unsatisfiable' => true]`: out-of-bounds or inverted
     *   range for `416 Range Not Satisfiable`.
     *
     * @return array{start: ?int, end: ?int, unsatisfiable: bool}|null
     */
    public static function parseByteRange(?string $header, int $totalSize): ?array
    {
        if ($header === null || $totalSize < 0) {
            return null;
        }

        if (preg_match(self::CONTROL_CHAR_REGEX, $header) === 1) {
            return null;
        }

        $trimmed = trim($header);
        if ($trimmed === '') {
            return null;
        }

        if (preg_match('/^bytes\s*=\s*(.+)$/i', $trimmed, $unitMatch) !== 1) {
            return null;
        }

        $spec = trim($unitMatch[1]);
        if ($spec === '' || str_contains($spec, ',')) {
            // Multi-range requests are intentionally ignored (RFC 9110 allows serving full 200 OK)
            return null;
        }

        if (preg_match('/^(\d*)-(\d*)$/D', $spec, $rangeMatch) !== 1) {
            return null;
        }

        $rawStart = $rangeMatch[1];
        $rawEnd = $rangeMatch[2];

        if ($rawStart === '' && $rawEnd === '') {
            return null;
        }

        // Any syntactically valid byte range against an empty representation is unsatisfiable (416)
        if ($totalSize === 0) {
            return [
                'start' => null,
                'end' => null,
                'unsatisfiable' => true,
            ];
        }

        // Suffix range: bytes=-<suffixLength>
        if ($rawStart === '') {
            $suffix = self::parseNonNegativeInt($rawEnd);
            if ($suffix === 0) {
                return [
                    'start' => null,
                    'end' => null,
                    'unsatisfiable' => true,
                ];
            }
            // Overflow (> PHP_INT_MAX) or suffix >= totalSize clamps to the full representation
            if ($suffix === null || $suffix >= $totalSize) {
                return [
                    'start' => 0,
                    'end' => $totalSize - 1,
                    'unsatisfiable' => false,
                ];
            }

            return [
                'start' => $totalSize - $suffix,
                'end' => $totalSize - 1,
                'unsatisfiable' => false,
            ];
        }

        $start = self::parseNonNegativeInt($rawStart);
        if ($start === null || $start >= $totalSize) {
            return [
                'start' => null,
                'end' => null,
                'unsatisfiable' => true,
            ];
        }

        // Open-ended range: bytes=<start>-
        if ($rawEnd === '') {
            return [
                'start' => $start,
                'end' => $totalSize - 1,
                'unsatisfiable' => false,
            ];
        }

        // Explicit range: bytes=<start>-<end>
        $end = self::parseNonNegativeInt($rawEnd);
        if ($end === null) {
            // End exceeded PHP_INT_MAX while start < totalSize -> clamp end to totalSize - 1
            return [
                'start' => $start,
                'end' => $totalSize - 1,
                'unsatisfiable' => false,
            ];
        }

        if ($start > $end) {
            return [
                'start' => null,
                'end' => null,
                'unsatisfiable' => true,
            ];
        }

        return [
            'start' => $start,
            'end' => min($end, $totalSize - 1),
            'unsatisfiable' => false,
        ];
    }

    /**
     * Returns true when `$mimeType` can execute scripts or active content in a browser.
     */
    public static function isActiveContentMime(string $mimeType): bool
    {
        $primary = strtolower(trim(explode(';', $mimeType, 2)[0]));
        if ($primary === '') {
            return false;
        }

        if (isset(self::ACTIVE_CONTENT_MIMES[$primary])) {
            return true;
        }

        // Treat any XML-based compound media type (e.g., +xml) as active content
        return str_ends_with($primary, '+xml');
    }

    /**
     * Formats an entry's ETag into a valid RFC 9110 quoted entity-tag.
     */
    public static function normalizeEtag(string $etag): string
    {
        $clean = trim(preg_replace(self::CONTROL_CHAR_REGEX, '', $etag) ?? '');
        if ($clean === '') {
            return '""';
        }

        if (preg_match('/^(?:W\/)?"(?:[^"\\\\]|\\\\.)*"$/D', $clean) === 1) {
            return $clean;
        }

        $unquoted = trim($clean, '"');
        $escaped = str_replace(['\\', '"'], ['\\\\', '\\"'], $unquoted);
        return '"' . $escaped . '"';
    }

    /**
     * Builds a safe RFC 6266 / RFC 5987 `Content-Disposition: attachment` header value.
     */
    public static function buildAttachmentDisposition(string $filename): string
    {
        $base = basename(str_replace('\\', '/', $filename));
        $cleanUtf8 = trim(preg_replace(self::CONTROL_CHAR_REGEX, '', $base) ?? '');
        $cleanUtf8 = str_replace(['/', '\\'], '_', $cleanUtf8);
        if ($cleanUtf8 === '' || $cleanUtf8 === '.' || $cleanUtf8 === '..') {
            $cleanUtf8 = 'download';
        }

        $asciiFallback = preg_replace('/[^A-Za-z0-9._ -]/', '_', $cleanUtf8) ?? 'download';
        $asciiFallback = trim(str_replace(['"', '\\'], '_', $asciiFallback));
        if ($asciiFallback === '' || $asciiFallback === '.' || $asciiFallback === '..') {
            $asciiFallback = 'download';
        }

        $encodedUtf8 = rawurlencode($cleanUtf8);

        return sprintf('attachment; filename="%s"; filename*=UTF-8\'\'%s', $asciiFallback, $encodedUtf8);
    }

    /**
     * Builds a safe RFC 6266 / RFC 5987 `Content-Disposition: inline` header value for allowlisted preview types.
     */
    public static function buildInlineDisposition(string $filename): string
    {
        $attachment = self::buildAttachmentDisposition($filename);
        return 'inline' . substr($attachment, strlen('attachment'));
    }

    /**
     * Returns true strictly for PNG, JPEG, WEBP, and PDF media types safe for sandboxed inline viewing.
     */
    public static function isSafeInlinePreviewMime(string $mimeType): bool
    {
        $primary = strtolower(trim(explode(';', $mimeType, 2)[0]));
        return $primary !== '' && isset(self::SAFE_INLINE_PREVIEW_MIMES[$primary]);
    }

    /**
     * Returns strict non-cacheable headers for `403 Forbidden` responses.
     *
     * @return array<string, string>
     */
    public static function buildForbiddenHeaders(): array
    {
        return [
            'Content-Type' => 'text/plain; charset=utf-8',
            'Cache-Control' => 'no-store, no-cache, must-revalidate, max-age=0',
            'Pragma' => 'no-cache',
            'Vary' => 'Cookie, Authorization',
            'X-Content-Type-Options' => 'nosniff',
            'X-Robots-Tag' => 'noindex, nofollow',
        ];
    }

    /**
     * Computes HTTP status, headers, and byte slice for `$entry` without sending output or exiting.
     * Used internally by `respond()` and directly testable in CLI verification suites.
     *
     * @param array<string, mixed>|null $server Optional $_SERVER override.
     * @return array{
     *     status: int,
     *     headers: array<string, string>,
     *     sendBody: bool,
     *     rangeStart: int,
     *     rangeEnd: int
     * }
     */
    public function prepareResponse(
        CacheEntry $entry,
        bool $isPrivate,
        ?string $downloadName = null,
        bool $allowInlineActiveContent = false,
        ?array $server = null,
        ?string $dispositionMode = null
    ): array {
        $srv = $server ?? $_SERVER;
        $method = strtoupper(trim((string) ($srv['REQUEST_METHOD'] ?? 'GET')));
        $isHead = ($method === 'HEAD');

        $etag = self::normalizeEtag($entry->etag);
        $lastModifiedTs = $entry->createdAt > 0 ? $entry->createdAt : $this->now();
        $lastModified = gmdate('D, d M Y H:i:s', $lastModifiedTs) . ' GMT';
        $contentType = self::sanitizeContentType($entry->mimeType);

        $baseHeaders = [
            'X-Content-Type-Options' => 'nosniff',
            'ETag' => $etag,
            'Last-Modified' => $lastModified,
        ];

        if ($isPrivate) {
            $baseHeaders['Cache-Control'] = $this->config->privateCacheControl;
            $baseHeaders['Vary'] = 'Cookie, Authorization';
            $baseHeaders['X-Robots-Tag'] = 'noindex, nofollow';
        } else {
            $ttl = $entry->expiresAt !== null
                ? max(0, $entry->expiresAt - $this->now())
                : $this->config->publicDefaultTtlSec;
            $baseHeaders['Cache-Control'] = 'public, max-age=' . $ttl;
        }

        // 1. Conditional request validation (304 Not Modified)
        $ifNoneMatch = self::readServerHeader($srv, 'HTTP_IF_NONE_MATCH');
        $ifModifiedSince = self::readServerHeader($srv, 'HTTP_IF_MODIFIED_SINCE');

        $isNotModified = false;
        if ($ifNoneMatch !== null) {
            // Per RFC 9110 §13.1.3, ignore If-Modified-Since whenever If-None-Match is present
            $isNotModified = self::matchesIfNoneMatch($ifNoneMatch, $etag);
        } elseif ($ifModifiedSince !== null) {
            $isNotModified = self::matchesIfModifiedSince($ifModifiedSince, $lastModifiedTs);
        }

        if ($isNotModified) {
            return [
                'status' => 304,
                'headers' => $baseHeaders,
                'sendBody' => false,
                'rangeStart' => 0,
                'rangeEnd' => -1,
            ];
        }

        $headers = $baseHeaders;
        $headers['Accept-Ranges'] = 'bytes';

        // 2. Byte-Range evaluation (GET requests only per RFC 9110 §14.2)
        $range = null;
        if ($method === 'GET') {
            $rangeHeader = self::readServerHeader($srv, 'HTTP_RANGE');
            if ($rangeHeader !== null && $this->matchesIfRange($srv, $etag, $lastModifiedTs)) {
                $range = self::parseByteRange($rangeHeader, $entry->sizeBytes);
            }
        }

        if ($range !== null && $range['unsatisfiable'] === true) {
            $headers['Content-Range'] = 'bytes */' . $entry->sizeBytes;
            $headers['Content-Length'] = '0';

            return [
                'status' => 416,
                'headers' => $headers,
                'sendBody' => false,
                'rangeStart' => 0,
                'rangeEnd' => -1,
            ];
        }

        // 3. Content-Type & Content-Disposition security headers (200 / 206)
        $headers['Content-Type'] = $contentType;

        $explicitDownload = ($downloadName !== null && trim($downloadName) !== '');
        $activeContentPrivate = $isPrivate && self::isActiveContentMime($contentType);
        $normalizedDispMode = $dispositionMode !== null ? strtolower(trim($dispositionMode)) : null;

        if ($normalizedDispMode === 'inline' && self::isSafeInlinePreviewMime($contentType) && !$explicitDownload) {
            $headers['Content-Disposition'] = self::buildInlineDisposition($entry->entryPath);
            $headers['Content-Security-Policy'] = "sandbox; default-src 'none'";
            $headers['Referrer-Policy'] = 'no-referrer';
        } else {
            $forceAttachment = $explicitDownload
                || $normalizedDispMode === 'attachment'
                || ($normalizedDispMode === 'inline' && !self::isSafeInlinePreviewMime($contentType))
                || ($activeContentPrivate && !$allowInlineActiveContent);

            if ($forceAttachment) {
                $targetFilename = $explicitDownload ? (string) $downloadName : $entry->entryPath;
                $headers['Content-Disposition'] = self::buildAttachmentDisposition($targetFilename);
                if ($normalizedDispMode !== null) {
                    $headers['Referrer-Policy'] = 'no-referrer';
                }
            }

            if ($activeContentPrivate && !$allowInlineActiveContent) {
                $headers['Content-Security-Policy'] = "default-src 'none'; sandbox";
            }
        }

        // 4. 206 Partial Content
        if ($range !== null && $range['unsatisfiable'] === false) {
            $start = (int) $range['start'];
            $end = (int) $range['end'];
            $length = ($end - $start) + 1;

            $headers['Content-Range'] = sprintf('bytes %d-%d/%d', $start, $end, $entry->sizeBytes);
            $headers['Content-Length'] = (string) $length;

            return [
                'status' => 206,
                'headers' => $headers,
                'sendBody' => true,
                'rangeStart' => $start,
                'rangeEnd' => $end,
            ];
        }

        // 5. 200 OK (or HEAD)
        $headers['Content-Length'] = (string) $entry->sizeBytes;
        $hasBytes = $entry->sizeBytes > 0;

        return [
            'status' => 200,
            'headers' => $headers,
            'sendBody' => (!$isHead && $hasBytes),
            'rangeStart' => 0,
            'rangeEnd' => $hasBytes ? ($entry->sizeBytes - 1) : -1,
        ];
    }

    /**
     * Streams the inclusive byte range `[$start..$end]` of `$entry` (SQLite BLOB or
     * sharded disk file) in 64 KB chunks with `connection_aborted()` checks.
     *
     * @param resource|null $outputStream Optional writable stream for CLI tests (defaults to PHP output).
     * @return int Total bytes written.
     * @throws CacheSecurityException If a disk path escapes private cache storage or is a symlink.
     * @throws CacheNotFoundException If a disk-backed file no longer exists.
     * @throws CacheException On invalid range bounds or read/write I/O failure.
     */
    public function streamEntryBytes(
        CacheEntry $entry,
        int $start,
        int $end,
        $outputStream = null,
        bool $checkConnectionAborted = true
    ): int {
        if ($outputStream !== null && (!is_resource($outputStream) || get_resource_type($outputStream) !== 'stream')) {
            throw new CacheException('streamEntryBytes() $outputStream must be a valid PHP stream resource or null.');
        }

        if ($entry->sizeBytes === 0 || $end < $start) {
            return 0;
        }

        if ($start < 0 || $end >= $entry->sizeBytes) {
            throw new CacheException(
                sprintf('Byte range %d-%d is out of bounds for entry size %d.', $start, $end, $entry->sizeBytes)
            );
        }

        $remaining = ($end - $start) + 1;
        $writtenTotal = 0;

        if ($entry->isBlob()) {
            $blob = $entry->blobData ?? '';
            $offset = $start;

            while ($remaining > 0) {
                if ($checkConnectionAborted && connection_aborted() !== 0) {
                    break;
                }

                $toWrite = min(self::STREAM_CHUNK_BYTES, $remaining);
                $chunk = substr($blob, $offset, $toWrite);
                if ($chunk === '') {
                    break;
                }

                $written = $this->emitChunk($chunk, $outputStream);
                $offset += $written;
                $remaining -= $written;
                $writtenTotal += $written;
            }

            return $writtenTotal;
        }

        // Disk-backed entry: resolve confined path and stream strictly in 64 KB chunks
        $absPath = $this->store->resolveAbsoluteDiskPath($entry);
        clearstatcache(true, $absPath);
        if (!is_file($absPath) || is_link($absPath) || !is_readable($absPath)) {
            throw new CacheNotFoundException('Cached disk file is missing or unreadable.');
        }

        $fp = @fopen($absPath, 'rb');
        if ($fp === false) {
            throw new CacheException('Failed to open cached disk file for streaming.');
        }

        try {
            if ($start > 0 && fseek($fp, $start, SEEK_SET) !== 0) {
                throw new CacheException(sprintf('Failed to seek cached disk file to byte offset %d.', $start));
            }

            while ($remaining > 0 && !feof($fp)) {
                if ($checkConnectionAborted && connection_aborted() !== 0) {
                    break;
                }

                $toRead = min(self::STREAM_CHUNK_BYTES, $remaining);
                $chunk = fread($fp, $toRead);
                if ($chunk === false) {
                    throw new CacheException('Failed while reading chunk from cached disk file.');
                }
                if ($chunk === '') {
                    break;
                }

                $written = $this->emitChunk($chunk, $outputStream);
                $remaining -= $written;
                $writtenTotal += $written;
            }
        } finally {
            @fclose($fp);
        }

        return $writtenTotal;
    }

    /**
     * Sends HTTP status, security/cache headers, and streams `$entry` (or handles
     * `HEAD` / `304` / `206` / `416`), then terminates execution.
     *
     * @throws CacheSecurityException If a disk-backed path fails confinement verification.
     * @throws CacheNotFoundException If a disk-backed file disappeared before streaming.
     * @throws CacheException On streaming I/O failure.
     */
    public function respond(
        CacheEntry $entry,
        bool $isPrivate,
        ?string $downloadName = null,
        bool $allowInlineActiveContent = false,
        ?string $dispositionMode = null
    ): never {
        $plan = $this->prepareResponse($entry, $isPrivate, $downloadName, $allowInlineActiveContent, null, $dispositionMode);

        // Pre-verify disk file existence before clearing buffers or sending 200/206 headers
        if ($plan['sendBody'] && $entry->isDisk()) {
            $absPath = $this->store->resolveAbsoluteDiskPath($entry);
            clearstatcache(true, $absPath);
            if (!is_file($absPath) || is_link($absPath) || !is_readable($absPath)) {
                throw new CacheNotFoundException('Cached disk file is missing or unreadable.');
            }
        }

        self::clearAllOutputBuffers();

        // Prevent transparent compression from corrupting Content-Length / Content-Range offsets
        if ($plan['sendBody'] && ini_get('zlib.output_compression')) {
            @ini_set('zlib.output_compression', '0');
        }
        if ($plan['status'] === 206 && function_exists('apache_setenv')) {
            @apache_setenv('no-gzip', '1');
        }

        // Remove any ambient PHP session cache_limiter headers so ETag/Cache-Control stay authoritative
        @header_remove('Pragma');
        @header_remove('Expires');

        http_response_code($plan['status']);

        if ($plan['status'] === 304) {
            @header_remove('Content-Type');
            @header_remove('Content-Length');
        }

        foreach ($plan['headers'] as $name => $value) {
            header($name . ': ' . $value, true);
        }

        if ($plan['sendBody']) {
            $this->streamEntryBytes($entry, $plan['rangeStart'], $plan['rangeEnd'], null, true);
        }

        exit;
    }

    /**
     * Emits a fail-closed `403 Forbidden` response with `Cache-Control: no-store`
     * and terminates execution.
     */
    public static function respondForbidden(string $message = '403 Forbidden'): never
    {
        self::clearAllOutputBuffers();
        http_response_code(403);
        foreach (self::buildForbiddenHeaders() as $name => $value) {
            header($name . ': ' . $value, true);
        }

        $method = strtoupper(trim((string) ($_SERVER['REQUEST_METHOD'] ?? 'GET')));
        if ($method !== 'HEAD') {
            $safeBody = preg_replace(self::CONTROL_CHAR_REGEX, '', $message) ?? '403 Forbidden';
            echo $safeBody . "\n";
        }

        exit;
    }

    /**
     * Clears every active PHP output buffer cleanly without risking an infinite loop.
     */
    private static function clearAllOutputBuffers(): void
    {
        while (ob_get_level() > 0) {
            if (!@ob_end_clean()) {
                break;
            }
        }
    }

    /**
     * Evaluates RFC 9110 §13.1.5 `If-Range` precondition (returns true when absent or matched).
     *
     * @param array<string, mixed> $server
     */
    private function matchesIfRange(array $server, string $etag, int $lastModifiedTs): bool
    {
        $ifRange = self::readServerHeader($server, 'HTTP_IF_RANGE');
        if ($ifRange === null) {
            return true;
        }

        // ETag form: RFC 9110 §13.1.5 requires STRONG comparison (weak W/ tags must never match)
        if (str_starts_with($ifRange, '"') || str_starts_with($ifRange, 'W/')) {
            if (str_starts_with($ifRange, 'W/') || str_starts_with($etag, 'W/')) {
                return false;
            }

            return hash_equals($etag, $ifRange);
        }

        // HTTP-date form: requires exact timestamp match
        $parsedDate = strtotime($ifRange);
        if ($parsedDate === false) {
            return false;
        }

        return $parsedDate === $lastModifiedTs;
    }

    /**
     * @param resource|null $outputStream
     */
    private function emitChunk(string $chunk, $outputStream): int
    {
        $length = strlen($chunk);

        if ($outputStream !== null) {
            $offset = 0;
            while ($offset < $length) {
                $slice = $offset === 0 ? $chunk : substr($chunk, $offset);
                $written = @fwrite($outputStream, $slice);
                if ($written === false || $written === 0) {
                    throw new CacheException('Failed writing chunk to output stream.');
                }
                $offset += $written;
            }
            return $length;
        }

        echo $chunk;
        flush();
        return $length;
    }

    private static function extractOpaqueEtag(string $normalizedEtag): ?string
    {
        if (preg_match('/^(?:W\/)?"((?:[^"\\\\]|\\\\.)*)"$/D', $normalizedEtag, $matches) === 1) {
            return $matches[1];
        }

        return null;
    }

    /**
     * Splits a comma-separated HTTP header value while respecting quoted strings.
     *
     * @return string[]
     */
    private static function splitHeaderList(string $header): array
    {
        $parts = [];
        $current = '';
        $inQuotes = false;
        $escaped = false;
        $len = strlen($header);

        for ($i = 0; $i < $len; $i++) {
            $ch = $header[$i];
            if ($inQuotes) {
                $current .= $ch;
                if ($escaped) {
                    $escaped = false;
                } elseif ($ch === '\\') {
                    $escaped = true;
                } elseif ($ch === '"') {
                    $inQuotes = false;
                }
            } else {
                if ($ch === '"') {
                    $inQuotes = true;
                    $current .= $ch;
                } elseif ($ch === ',') {
                    $parts[] = $current;
                    $current = '';
                } else {
                    $current .= $ch;
                }
            }
        }

        $parts[] = $current;
        return $parts;
    }

    /**
     * Parses an unsigned decimal digit string without float coercion or integer overflow.
     * Returns null if empty, non-digit, or exceeds PHP_INT_MAX.
     */
    private static function parseNonNegativeInt(string $digits): ?int
    {
        if ($digits === '' || !ctype_digit($digits)) {
            return null;
        }

        $trimmed = ltrim($digits, '0');
        if ($trimmed === '') {
            return 0;
        }

        $maxStr = (string) PHP_INT_MAX;
        $trimmedLen = strlen($trimmed);
        $maxLen = strlen($maxStr);

        if ($trimmedLen > $maxLen || ($trimmedLen === $maxLen && strcmp($trimmed, $maxStr) > 0)) {
            return null;
        }

        return (int) $trimmed;
    }

    private static function sanitizeContentType(string $mimeType): string
    {
        $trimmed = trim($mimeType);
        if (
            $trimmed === ''
            || preg_match(self::CONTROL_CHAR_REGEX, $trimmed) === 1
            || preg_match(self::MIME_TYPE_REGEX, $trimmed) !== 1
        ) {
            return 'application/octet-stream';
        }

        return $trimmed;
    }

    /**
     * @param array<string, mixed> $server
     */
    private static function readServerHeader(array $server, string $key): ?string
    {
        if (!isset($server[$key]) || !is_string($server[$key])) {
            return null;
        }

        $trimmed = trim($server[$key]);
        if ($trimmed === '' || preg_match(self::CONTROL_CHAR_REGEX, $trimmed) === 1) {
            return null;
        }

        return $trimmed;
    }

    private function now(): int
    {
        if ($this->clock !== null) {
            return (int) ($this->clock)();
        }

        return time();
    }
}
