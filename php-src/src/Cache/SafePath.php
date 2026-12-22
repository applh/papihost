<?php
declare(strict_types=1);

namespace PapiHost\Cache;

/**
 * Security-critical host, ZIP entry, public URI, and sharded cache path helpers.
 *
 * Every method fails closed by throwing CacheSecurityException on malformed
 * or potentially malicious inputs.
 */
final class SafePath
{
    private const HOST_REGEX = '/^[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?$/D';
    private const CACHE_KEY_REGEX = '/^[a-f0-9]{2,128}$/D';
    private const CONTROL_CHAR_REGEX = '/[\x00-\x1F\x7F]/';

    private const MAX_ZIP_ENTRY_LENGTH = 4096;
    private const MAX_PUBLIC_URI_LENGTH = 2048;

    /** @var string[] */
    private const FORBIDDEN_PUBLIC_EXTENSIONS = [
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
        'htaccess',
        'htpasswd',
        'ini',
    ];

    /** @var string[] */
    private const FORBIDDEN_PUBLIC_FILENAMES = [
        '.htaccess',
        '.htpasswd',
        'php.ini',
        '.user.ini',
        'web.config',
    ];

    private function __construct()
    {
    }

    /**
     * Sanitizes an HTTP Host header value: strips valid :port, lowercases,
     * validates against ^[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?$, rejects '..',
     * and validates DNS label bounds.
     *
     * @throws CacheSecurityException
     */
    public static function sanitizeHost(string $rawHost): string
    {
        if ($rawHost === '' || preg_match(self::CONTROL_CHAR_REGEX, $rawHost) === 1) {
            throw new CacheSecurityException('Host header is empty or contains control characters.');
        }

        $trimmed = trim($rawHost);
        if ($trimmed === '') {
            throw new CacheSecurityException('Host header is empty.');
        }

        $host = $trimmed;
        if (str_contains($host, ':')) {
            $parts = explode(':', $host);
            if (count($parts) !== 2) {
                throw new CacheSecurityException('Host header contains an invalid port specification.');
            }
            [$host, $port] = $parts;
            if ($port === '' || preg_match('/^[1-9]\d{0,4}$/D', $port) !== 1) {
                throw new CacheSecurityException('Host header contains an invalid port.');
            }
            $portNum = (int) $port;
            if ($portNum < 1 || $portNum > 65535) {
                throw new CacheSecurityException('Host header port is out of range.');
            }
        }

        $host = strtolower($host);

        if (str_contains($host, '..')) {
            throw new CacheSecurityException('Host header must not contain consecutive dots.');
        }

        if (preg_match(self::HOST_REGEX, $host) !== 1) {
            throw new CacheSecurityException('Host header failed strict hostname validation.');
        }

        foreach (explode('.', $host) as $label) {
            $len = strlen($label);
            if ($len < 1 || $len > 63 || $label[0] === '-' || $label[$len - 1] === '-') {
                throw new CacheSecurityException('Host header contains an invalid DNS label.');
            }
        }

        return $host;
    }

    /**
     * Normalizes a relative ZIP archive entry path while blocking Zip Slip,
     * null bytes, control chars, backslashes, Windows drive prefixes, leading/trailing
     * slashes, empty segments, and '..' traversal.
     *
     * @throws CacheSecurityException
     */
    public static function normalizeZipEntry(string $rawPath): string
    {
        if ($rawPath === '' || strlen($rawPath) > self::MAX_ZIP_ENTRY_LENGTH) {
            throw new CacheSecurityException('ZIP entry path is empty or exceeds maximum length.');
        }

        if (str_contains($rawPath, "\0") || preg_match(self::CONTROL_CHAR_REGEX, $rawPath) === 1) {
            throw new CacheSecurityException('ZIP entry path contains null bytes or control characters.');
        }

        if (str_contains($rawPath, '\\')) {
            throw new CacheSecurityException('ZIP entry path must not contain backslashes.');
        }

        if (preg_match('/^[a-zA-Z]:/', $rawPath) === 1) {
            throw new CacheSecurityException('ZIP entry path must not contain a drive letter prefix.');
        }

        if (str_starts_with($rawPath, '/') || str_ends_with($rawPath, '/')) {
            throw new CacheSecurityException('ZIP entry path must be a relative file path without leading or trailing slashes.');
        }

        $normalized = [];
        foreach (explode('/', $rawPath) as $segment) {
            if ($segment === '') {
                throw new CacheSecurityException('ZIP entry path contains an empty path segment.');
            }
            if ($segment === '..') {
                throw new CacheSecurityException('ZIP entry path traversal is not permitted.');
            }
            if ($segment === '.') {
                continue;
            }
            $normalized[] = $segment;
        }

        if ($normalized === []) {
            throw new CacheSecurityException('ZIP entry path resolves to an empty path.');
        }

        return implode('/', $normalized);
    }

    /**
     * Normalizes a public HTTP request URI for safe mapping under public/cache/public/{host}/.
     *
     * Rejects traversal (raw or encoded), query strings, fragments, backslashes,
     * null/control characters, hidden dotfiles/directories, and executable script
     * extensions (.php, .phtml, .phar, .htaccess, etc.). Maps trailing '/' to '/index.html'.
     *
     * @throws CacheSecurityException
     */
    public static function normalizePublicUri(string $rawUri): string
    {
        if ($rawUri === '' || strlen($rawUri) > self::MAX_PUBLIC_URI_LENGTH) {
            throw new CacheSecurityException('Public URI is empty or exceeds maximum length.');
        }

        if (str_contains($rawUri, "\0") || preg_match(self::CONTROL_CHAR_REGEX, $rawUri) === 1) {
            throw new CacheSecurityException('Public URI contains null bytes or control characters.');
        }

        if (str_contains($rawUri, '?') || str_contains($rawUri, '#')) {
            throw new CacheSecurityException('Public cache URI must not contain query strings or fragments.');
        }

        if (str_contains($rawUri, '\\')) {
            throw new CacheSecurityException('Public URI must not contain backslashes.');
        }

        if (!str_starts_with($rawUri, '/')) {
            throw new CacheSecurityException('Public URI must start with a forward slash.');
        }

        if (str_contains($rawUri, '//')) {
            throw new CacheSecurityException('Public URI must not contain consecutive slashes.');
        }

        // Block percent-encoded null bytes, path separators, and double-encoding smuggling
        if (preg_match('/%(?:00|2f|5c|25)/i', $rawUri) === 1) {
            throw new CacheSecurityException('Public URI contains forbidden percent-encoded sequences.');
        }

        $decoded = rawurldecode($rawUri);

        if (
            $decoded === '' ||
            str_contains($decoded, "\0") ||
            preg_match(self::CONTROL_CHAR_REGEX, $decoded) === 1 ||
            str_contains($decoded, '\\') ||
            str_contains($decoded, '?') ||
            str_contains($decoded, '#') ||
            !str_starts_with($decoded, '/') ||
            str_contains($decoded, '//')
        ) {
            throw new CacheSecurityException('Decoded public URI failed safety checks.');
        }

        $mapped = str_ends_with($decoded, '/') ? ($decoded . 'index.html') : $decoded;

        $segments = explode('/', substr($mapped, 1));
        if ($segments === []) {
            throw new CacheSecurityException('Public URI resolved to an empty path.');
        }

        $safeSegments = [];
        foreach ($segments as $segment) {
            if ($segment === '' || $segment === '.' || $segment === '..') {
                throw new CacheSecurityException('Public URI contains an invalid or traversal segment.');
            }

            if (str_starts_with($segment, '.') || rtrim($segment, " \t.") !== $segment) {
                throw new CacheSecurityException('Public URI must not reference hidden dotfiles or trailing dot/whitespace segments.');
            }

            if (preg_match('/^[a-zA-Z]:/', $segment) === 1) {
                throw new CacheSecurityException('Public URI must not contain drive prefixes.');
            }

            $lower = strtolower($segment);
            if (in_array($lower, self::FORBIDDEN_PUBLIC_FILENAMES, true)) {
                throw new CacheSecurityException('Public URI references a forbidden server configuration file.');
            }

            // Block Apache multi-extension script execution vectors (e.g., shell.php.jpg)
            if (preg_match('/\.(?:php[0-9]?|phtml|phar|pht|phps)\./i', $segment) === 1) {
                throw new CacheSecurityException('Public URI contains a forbidden script extension sequence.');
            }

            $ext = strtolower((string) pathinfo($segment, PATHINFO_EXTENSION));
            if ($ext !== '' && in_array($ext, self::FORBIDDEN_PUBLIC_EXTENSIONS, true)) {
                throw new CacheSecurityException(
                    sprintf("Public URI extension '.%s' is forbidden in public cache.", $ext)
                );
            }

            $safeSegments[] = $segment;
        }

        return '/' . implode('/', $safeSegments);
    }

    /**
     * Converts a validated lowercase hex cache key into a 2-character sharded relative path.
     *
     * Example: 'a3f9...' -> 'a3/a3f9....bin'
     *
     * @throws CacheSecurityException
     */
    public static function shardedRelativePath(string $cacheKey): string
    {
        if (preg_match(self::CACHE_KEY_REGEX, $cacheKey) !== 1) {
            throw new CacheSecurityException('Cache key must be a lowercase hexadecimal string (2-128 chars).');
        }

        return substr($cacheKey, 0, 2) . '/' . $cacheKey . '.bin';
    }
}
