<?php
declare(strict_types=1);

namespace PapiHost\Core;

use PapiHost\Cache\HttpFileResponder;

/**
 * Shared HTTP header parsing, protocol detection, and conditional caching utilities.
 */
final class HttpHeaders
{
    private const CONTROL_CHAR_REGEX = '/[\x00-\x1F\x7F]/';

    private function __construct()
    {
    }

    /**
     * Reads a `$_SERVER` HTTP header value safely, rejecting control characters.
     *
     * @param array<string, mixed> $server
     */
    public static function readServerHeader(array $server, string $key): ?string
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

    /**
     * Detects whether the incoming request arrived over HTTPS (directly or via proxy).
     *
     * @param array<string, mixed> $server
     */
    public static function isHttps(array $server): bool
    {
        $https = strtolower((string) ($server['HTTPS'] ?? ''));
        if ($https === 'on' || $https === '1') {
            return true;
        }

        $proto = strtolower((string) ($server['HTTP_X_FORWARDED_PROTO'] ?? ''));
        return $proto === 'https';
    }

    /**
     * Evaluates RFC 9110 §13.1.3 conditional GET/HEAD headers (`If-None-Match` takes
     * precedence over `If-Modified-Since`).
     *
     * @param array<string, mixed> $server
     */
    public static function isNotModified(array $server, string $etag, int $lastModifiedTs): bool
    {
        $ifNoneMatch = self::readServerHeader($server, 'HTTP_IF_NONE_MATCH');
        if ($ifNoneMatch !== null) {
            return HttpFileResponder::matchesIfNoneMatch($ifNoneMatch, $etag);
        }

        $ifModifiedSince = self::readServerHeader($server, 'HTTP_IF_MODIFIED_SINCE');
        if ($ifModifiedSince !== null) {
            return HttpFileResponder::matchesIfModifiedSince($ifModifiedSince, $lastModifiedTs);
        }

        return false;
    }

    /**
     * Returns hardened default headers for non-cacheable plain-text error responses.
     *
     * @param array<string, string> $extra
     * @return array<string, string>
     */
    public static function plainTextErrorHeaders(array $extra = []): array
    {
        return array_merge([
            'Content-Type' => 'text/plain; charset=utf-8',
            'X-Content-Type-Options' => 'nosniff',
            'Cache-Control' => 'no-store, max-age=0',
        ], $extra);
    }

    /**
     * Converts a lowercase HTTP header name into canonical Title-Case.
     */
    public static function canonicalName(string $lower): string
    {
        return implode('-', array_map('ucfirst', explode('-', $lower)));
    }
}
