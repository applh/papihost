<?php
declare(strict_types=1);

namespace PapiHost\Core;

use PapiHost\Domains\ProxySecurityGuard;

/**
 * Allowlisted, SSRF-hardened HTTPS client for server-side outbound fetches
 * (e.g., read-only GitHub public repo reader).
 *
 * Enforces:
 * - HTTPS-only scheme (no plaintext HTTP, no credentials in URL, port 443 only)
 * - Strict destination hostname allowlist (checked on initial URL AND every redirect hop)
 * - DNS resolution + private/loopback/metadata IP blocking via ProxySecurityGuard
 * - DNS IP pinning via HardenedHttpClient (prevents DNS rebinding)
 * - Manual redirect handling (max 3 hops) that strips Authorization when host changes
 * - Hard response byte cap
 */
final class SafeHttpClient
{
    private const DEFAULT_TIMEOUT_SEC = 10;
    private const DEFAULT_MAX_BYTES = 262144;
    private const MAX_ALLOWED_BYTES = 1048576;
    private const MAX_REDIRECTS = 3;

    /**
     * Performs an allowlisted HTTPS GET request with IP pinning and safe redirect validation.
     *
     * @param string[] $allowedHosts Lowercase exact hostnames permitted (e.g. ['api.github.com', 'raw.githubusercontent.com']).
     * @param array<string, string> $headers Request headers.
     * @param callable|null $transport Optional test transport: fn(string $url, array $headers, string $pinnedIp, int $timeoutSec): array{status:int,headers:array<string,string>,body:string}
     * @return array{
     *   status: int,
     *   headers: array<string, string>,
     *   body: string,
     *   final_url: string,
     *   truncated: bool,
     *   redirects: int
     * }
     */
    public static function get(
        string $url,
        array $allowedHosts,
        array $headers = [],
        int $timeoutSec = self::DEFAULT_TIMEOUT_SEC,
        int $maxBytes = self::DEFAULT_MAX_BYTES,
        int $maxRedirects = self::MAX_REDIRECTS,
        ?callable $transport = null
    ): array {
        $normalizedAllowed = [];
        foreach ($allowedHosts as $h) {
            $clean = strtolower(trim($h));
            if ($clean !== '') {
                $normalizedAllowed[$clean] = true;
            }
        }
        if ($normalizedAllowed === []) {
            throw new \InvalidArgumentException('SafeHttpClient requires at least one allowlisted host.');
        }

        $timeoutSec = max(2, min(30, $timeoutSec));
        $maxBytes = max(1024, min(self::MAX_ALLOWED_BYTES, $maxBytes));
        $maxRedirects = max(0, min(self::MAX_REDIRECTS, $maxRedirects));

        $currentUrl = trim($url);
        $currentHeaders = $headers;
        $initialHost = '';
        $redirects = 0;

        while (true) {
            $parsed = self::validateUrlAgainstAllowlist($currentUrl, $normalizedAllowed);
            $currentHost = $parsed['host'];
            if ($initialHost === '') {
                $initialHost = $currentHost;
            }

            // Strip Authorization header if a redirect moved to a different host
            if ($currentHost !== $initialHost) {
                $currentHeaders = self::stripSensitiveHeaders($currentHeaders);
            }

            $transportTruncated = false;
            if ($transport !== null) {
                $pinnedIp = '203.0.113.10';
                $rawResponse = $transport($currentUrl, $currentHeaders, $pinnedIp, $timeoutSec);
                $status = (int) ($rawResponse['status'] ?? 0);
                $respHeaders = self::normalizeHeaders(is_array($rawResponse['headers'] ?? null) ? $rawResponse['headers'] : []);
                $body = (string) ($rawResponse['body'] ?? '');
            } else {
                $resolved = ProxySecurityGuard::resolveAndValidateTarget($currentUrl);
                $pinnedIp = (string) ($resolved['pinned_ip'] ?? '');
                if ($pinnedIp === '') {
                    throw new \RuntimeException('SafeHttpClient failed to resolve a valid public IP address.');
                }

                $headerLines = [];
                $hasUserAgent = false;
                foreach ($currentHeaders as $hName => $hVal) {
                    if (strtolower($hName) === 'user-agent') {
                        $hasUserAgent = true;
                    }
                    $headerLines[] = $hName . ': ' . $hVal;
                }
                if (!$hasUserAgent) {
                    $headerLines[] = 'User-Agent: PapiHost-SafeHttpClient/1.8.1';
                }

                $httpRes = HardenedHttpClient::send([
                    'method' => 'GET',
                    'url' => $currentUrl,
                    'host' => $currentHost,
                    'port' => $parsed['port'],
                    'pinned_ip' => $pinnedIp,
                    'headers' => $headerLines,
                    'connect_timeout_sec' => min(5, $timeoutSec),
                    'timeout_sec' => $timeoutSec,
                    'max_bytes' => $maxBytes,
                    'truncate_on_max_bytes' => true,
                    'auto_decompress' => true,
                ]);
                $status = (int) ($httpRes['status'] ?? 0);
                $respHeaders = self::normalizeHeaders(is_array($httpRes['headers'] ?? null) ? $httpRes['headers'] : []);
                $body = (string) ($httpRes['body'] ?? '');
                $transportTruncated = (bool) ($httpRes['truncated'] ?? false);
            }

            if (in_array($status, [301, 302, 303, 307, 308], true)) {
                $location = trim((string) ($respHeaders['location'] ?? ''));
                if ($location === '') {
                    throw new \RuntimeException(sprintf('SafeHttpClient received HTTP %d redirect without Location header.', $status));
                }
                if ($redirects >= $maxRedirects) {
                    throw new \RuntimeException(sprintf('SafeHttpClient exceeded maximum redirects (%d).', $maxRedirects));
                }
                $currentUrl = self::resolveRedirectUrl($currentUrl, $location);
                $redirects++;
                continue;
            }

            $truncated = $transportTruncated;
            if (strlen($body) > $maxBytes) {
                $body = substr($body, 0, $maxBytes);
                $truncated = true;
            }

            return [
                'status' => $status,
                'headers' => $respHeaders,
                'body' => $body,
                'final_url' => $currentUrl,
                'truncated' => $truncated,
                'redirects' => $redirects,
            ];
        }
    }

    /**
     * Validates HTTPS-only scheme, absence of embedded credentials, standard port 443,
     * and strict hostname membership in $allowedHostMap.
     *
     * @param array<string, bool> $allowedHostMap
     * @return array{host: string, scheme: string, port: int}
     */
    public static function validateUrlAgainstAllowlist(string $url, array $allowedHostMap): array
    {
        if ($url === '' || strlen($url) > 2048 || preg_match('/[\x00-\x1F\x7F]/', $url) === 1) {
            throw new \InvalidArgumentException('Invalid outbound URL.');
        }

        $parts = parse_url($url);
        if (!is_array($parts)) {
            throw new \InvalidArgumentException('Malformed outbound URL.');
        }

        $scheme = strtolower((string) ($parts['scheme'] ?? ''));
        if ($scheme !== 'https') {
            throw new \InvalidArgumentException('SafeHttpClient permits HTTPS URLs only.');
        }

        if (isset($parts['user']) || isset($parts['pass'])) {
            throw new \InvalidArgumentException('SafeHttpClient forbids embedded URL credentials.');
        }

        $host = strtolower(trim((string) ($parts['host'] ?? '')));
        if ($host === '' || filter_var($host, FILTER_VALIDATE_IP) !== false) {
            throw new \InvalidArgumentException('SafeHttpClient requires an allowlisted DNS hostname (IP literals blocked).');
        }

        $port = isset($parts['port']) ? (int) $parts['port'] : 443;
        if ($port !== 443) {
            throw new \InvalidArgumentException('SafeHttpClient permits standard HTTPS port 443 only.');
        }

        if (!isset($allowedHostMap[$host])) {
            throw new \RuntimeException(sprintf('Outbound host "%s" is not in the SafeHttpClient allowlist.', $host));
        }

        return [
            'host' => $host,
            'scheme' => $scheme,
            'port' => $port,
        ];
    }

    private static function resolveRedirectUrl(string $baseUrl, string $location): string
    {
        if (preg_match('#^https://#i', $location) === 1) {
            return $location;
        }
        if (preg_match('#^[a-z][a-z0-9+.-]*:#i', $location) === 1) {
            throw new \RuntimeException('SafeHttpClient blocked redirect to non-HTTPS scheme.');
        }
        $base = parse_url($baseUrl);
        if (!is_array($base) || empty($base['host'])) {
            throw new \RuntimeException('Cannot resolve relative redirect URL.');
        }
        $origin = 'https://' . strtolower((string) $base['host']);
        if (str_starts_with($location, '//')) {
            return 'https:' . $location;
        }
        if (str_starts_with($location, '/')) {
            return $origin . $location;
        }
        $basePath = (string) ($base['path'] ?? '/');
        $dir = rtrim(dirname($basePath), '/');
        return $origin . ($dir !== '' ? $dir : '') . '/' . $location;
    }

    /**
     * @param array<string, mixed> $headers
     * @return array<string, string>
     */
    private static function normalizeHeaders(array $headers): array
    {
        $out = [];
        foreach ($headers as $k => $v) {
            if (!is_string($k)) {
                continue;
            }
            $out[strtolower(trim($k))] = is_array($v) ? implode(', ', $v) : trim((string) $v);
        }
        return $out;
    }

    /**
     * @param array<string, string> $headers
     * @return array<string, string>
     */
    private static function stripSensitiveHeaders(array $headers): array
    {
        $out = [];
        foreach ($headers as $k => $v) {
            $lk = strtolower(trim($k));
            if ($lk === 'authorization' || $lk === 'cookie' || $lk === 'x-api-key') {
                continue;
            }
            $out[$k] = $v;
        }
        return $out;
    }

    private function __construct()
    {
    }
}
