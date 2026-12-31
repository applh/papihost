<?php
declare(strict_types=1);

namespace PapiHost\Domains;

use PapiHost\Cache\CacheSecurityException;
use PapiHost\Cache\SafePath;

/**
 * Outbound network & proxy-loop security guard for PHP shared-hosting reverse proxying.
 *
 * Enforces:
 *  - Strict http/https scheme validation (no userinfo, no control chars, ports 80/443 only).
 *  - Pre-connection DNS resolution rejecting all loopback, private LAN, link-local,
 *    carrier-grade NAT, multicast, cloud metadata, and reserved IPv4/IPv6 ranges.
 *  - Self-host and Via-header proxy loop prevention.
 */
final class ProxySecurityGuard
{
    public const PROXY_VIA_MARKER = 'papihost-proxy';

    /** @var int[] */
    private const ALLOWED_PORTS = [80, 443];

    private function __construct()
    {
    }

    /**
     * Validates target URL syntax without performing DNS resolution (used during config writes).
     *
     * @param string[] $blockedHosts Lowercase managed hostnames to block self-proxying.
     * @return array{
     *     scheme: string,
     *     host: string,
     *     port: int,
     *     path: string,
     *     query: string,
     *     normalized_url: string
     * }
     * @throws \InvalidArgumentException
     */
    public static function validateTargetUrlSyntax(string $rawUrl, array $blockedHosts = []): array
    {
        $trimmed = trim($rawUrl);
        if ($trimmed === '' || strlen($trimmed) > 2048 || preg_match('/[\x00-\x1F\x7F]/', $trimmed) === 1) {
            throw new \InvalidArgumentException('Proxy target URL is empty, too long, or contains control characters.');
        }

        $parts = parse_url($trimmed);
        if (!is_array($parts)) {
            throw new \InvalidArgumentException('Proxy target URL could not be parsed.');
        }

        $scheme = strtolower((string) ($parts['scheme'] ?? ''));
        if ($scheme !== 'https' && $scheme !== 'http') {
            throw new \InvalidArgumentException('Proxy target URL must use http:// or https://.');
        }

        if (isset($parts['user']) || isset($parts['pass'])) {
            throw new \InvalidArgumentException('Proxy target URL must not include embedded credentials.');
        }

        $rawHost = strtolower(trim((string) ($parts['host'] ?? '')));
        if ($rawHost === '') {
            throw new \InvalidArgumentException('Proxy target URL must include a valid hostname.');
        }

        // Reject bracketed IPv6 or literal IPv4 addresses that are non-public immediately
        $unbracketedHost = trim($rawHost, '[]');
        if (filter_var($unbracketedHost, FILTER_VALIDATE_IP) !== false) {
            if (!self::isPublicIp($unbracketedHost)) {
                throw new \InvalidArgumentException(
                    sprintf("Proxy target IP '%s' is in a restricted private, loopback, or metadata range.", $unbracketedHost)
                );
            }
            $host = $unbracketedHost;
        } else {
            try {
                $host = SafePath::sanitizeHost($rawHost);
            } catch (CacheSecurityException $e) {
                throw new \InvalidArgumentException('Invalid proxy target hostname: ' . $e->getMessage(), 0, $e);
            }

            if ($host === 'localhost' || str_ends_with($host, '.localhost') || str_ends_with($host, '.local') || str_ends_with($host, '.internal')) {
                throw new \InvalidArgumentException(sprintf("Proxy target hostname '%s' is reserved for internal networks.", $host));
            }
        }

        foreach ($blockedHosts as $blocked) {
            if (strtolower(trim($blocked)) === $host) {
                throw new \InvalidArgumentException(
                    sprintf("Proxy target '%s' cannot point to a hostname managed by this PapiHost instance.", $host)
                );
            }
        }

        $port = isset($parts['port']) ? (int) $parts['port'] : ($scheme === 'https' ? 443 : 80);
        if (!in_array($port, self::ALLOWED_PORTS, true)) {
            throw new \InvalidArgumentException(
                sprintf('Proxy target port %d is not permitted. Only standard HTTP (80) and HTTPS (443) ports are allowed.', $port)
            );
        }

        $path = isset($parts['path']) && is_string($parts['path']) && $parts['path'] !== ''
            ? $parts['path']
            : '/';
        if (!str_starts_with($path, '/')) {
            $path = '/' . $path;
        }

        $query = isset($parts['query']) && is_string($parts['query']) ? $parts['query'] : '';
        $isDefaultPort = ($scheme === 'https' && $port === 443) || ($scheme === 'http' && $port === 80);
        $authority = str_contains($host, ':') ? '[' . $host . ']' : $host;
        if (!$isDefaultPort) {
            $authority .= ':' . $port;
        }

        $normalizedPath = $path === '/' ? '' : rtrim($path, '/');
        $normalizedUrl = $scheme . '://' . $authority . $normalizedPath . ($query !== '' ? '?' . $query : '');

        return [
            'scheme' => $scheme,
            'host' => $host,
            'port' => $port,
            'path' => $path,
            'query' => $query,
            'normalized_url' => $normalizedUrl,
        ];
    }

    /**
     * Resolves DNS records for a hostname (or validates a literal IP), confirms every
     * resolved IP is globally routable, and returns unique public IPs with IPv4 preferred first.
     *
     * @param (callable(string): string[])|null $dnsResolver Optional custom resolver for deterministic CLI tests.
     * @return string[]
     * @throws \RuntimeException
     */
    public static function resolveAndValidatePublicIps(string $host, ?callable $dnsResolver = null): array
    {
        $cleanHost = strtolower(trim($host, " \t\n\r\0\x0B[]"));
        if ($cleanHost === '') {
            throw new \RuntimeException('Upstream host is empty.');
        }

        if (filter_var($cleanHost, FILTER_VALIDATE_IP) !== false) {
            if (!self::isPublicIp($cleanHost)) {
                throw new \RuntimeException(sprintf("Blocked non-public proxy IP '%s'.", $cleanHost));
            }
            return [$cleanHost];
        }

        if (
            $cleanHost === 'localhost'
            || str_ends_with($cleanHost, '.localhost')
            || str_ends_with($cleanHost, '.local')
            || str_ends_with($cleanHost, '.internal')
        ) {
            throw new \RuntimeException(sprintf("Upstream host '%s' is reserved for internal networks.", $cleanHost));
        }

        $ips = $dnsResolver !== null
            ? $dnsResolver($cleanHost)
            : self::resolveHostIps($cleanHost);

        $uniqueIps = [];
        foreach ($ips as $ip) {
            if (!is_string($ip)) {
                continue;
            }
            $candidate = trim($ip);
            if ($candidate === '' || filter_var($candidate, FILTER_VALIDATE_IP) === false) {
                continue;
            }
            if (!self::isPublicIp($candidate)) {
                throw new \RuntimeException(
                    sprintf("Upstream host '%s' resolved to restricted IP '%s'.", $cleanHost, $candidate)
                );
            }
            $uniqueIps[] = $candidate;
        }

        $uniqueIps = array_values(array_unique($uniqueIps));
        if ($uniqueIps === []) {
            throw new \RuntimeException(sprintf("Unable to resolve any public IP address for upstream host '%s'.", $cleanHost));
        }

        // Prefer an IPv4 address first for broadest shared-hosting outbound routing compatibility
        $v4 = [];
        $v6 = [];
        foreach ($uniqueIps as $ip) {
            if (filter_var($ip, FILTER_VALIDATE_IP, FILTER_FLAG_IPV4) !== false) {
                $v4[] = $ip;
            } else {
                $v6[] = $ip;
            }
        }

        return array_merge($v4, $v6);
    }

    /**
     * Validates URL syntax, resolves DNS records, confirms every resolved IP is public,
     * and returns the first verified public IP for CURLOPT_RESOLVE pinning.
     *
     * @param string[] $blockedHosts
     * @param (callable(string): string[])|null $dnsResolver Optional custom resolver for deterministic CLI tests.
     * @return array{
     *     scheme: string,
     *     host: string,
     *     port: int,
     *     path: string,
     *     query: string,
     *     normalized_url: string,
     *     pinned_ip: string,
     *     resolved_ips: string[]
     * }
     */
    public static function resolveAndValidateTarget(
        string $rawUrl,
        array $blockedHosts = [],
        ?callable $dnsResolver = null
    ): array {
        $parsed = self::validateTargetUrlSyntax($rawUrl, $blockedHosts);
        $uniqueIps = self::resolveAndValidatePublicIps($parsed['host'], $dnsResolver);

        $parsed['pinned_ip'] = $uniqueIps[0];
        $parsed['resolved_ips'] = $uniqueIps;
        return $parsed;
    }

    /**
     * Returns true ONLY if `$ip` is a globally routable public IPv4 or IPv6 address.
     * Rejects loopback, private LAN, link-local/cloud metadata, CGNAT (100.64.0.0/10),
     * multicast, benchmarking, unspecified, and IPv4-mapped private IPv6 addresses.
     */
    public static function isPublicIp(string $ip): bool
    {
        $trimmed = trim($ip);
        if (filter_var($trimmed, FILTER_VALIDATE_IP) === false) {
            return false;
        }

        // Unwrap IPv4-mapped IPv6 addresses (e.g. ::ffff:127.0.0.1 or ::ffff:7f00:1)
        if (filter_var($trimmed, FILTER_VALIDATE_IP, FILTER_FLAG_IPV6) !== false) {
            $packed = @inet_pton($trimmed);
            if ($packed === false || strlen($packed) !== 16) {
                return false;
            }

            if (substr($packed, 0, 12) === "\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\xff\xff") {
                $mappedV4 = @inet_ntop(substr($packed, 12, 4));
                return is_string($mappedV4) && self::isPublicIp($mappedV4);
            }

            // Reject IPv6 multicast (ff00::/8) and documentation (2001:db8::/32)
            if ((ord($packed[0]) & 0xff) === 0xff) {
                return false;
            }
            if (substr($packed, 0, 4) === "\x20\x01\x0d\xb8") {
                return false;
            }

            return filter_var(
                $trimmed,
                FILTER_VALIDATE_IP,
                FILTER_FLAG_IPV6 | FILTER_FLAG_NO_PRIV_RANGE | FILTER_FLAG_NO_RES_RANGE
            ) !== false;
        }

        if (
            filter_var(
                $trimmed,
                FILTER_VALIDATE_IP,
                FILTER_FLAG_IPV4 | FILTER_FLAG_NO_PRIV_RANGE | FILTER_FLAG_NO_RES_RANGE
            ) === false
        ) {
            return false;
        }

        $long = ip2long($trimmed);
        if ($long === false) {
            return false;
        }
        $unsigned = (int) sprintf('%u', $long);

        // Additional explicit CIDR blocks not covered by PHP's NO_PRIV_RANGE / NO_RES_RANGE flags:
        // 100.64.0.0/10 (Carrier-Grade NAT RFC 6598)
        // 198.18.0.0/15 (Network benchmark RFC 2544)
        // 224.0.0.0/4   (Multicast)
        $extraBlockedRanges = [
            [0x64400000, 0x647FFFFF], // 100.64.0.0 - 100.127.255.255
            [0xC6120000, 0xC613FFFF], // 198.18.0.0 - 198.19.255.255
            [0xE0000000, 0xFFFFFFFF], // 224.0.0.0 - 255.255.255.255
        ];

        foreach ($extraBlockedRanges as [$start, $end]) {
            if ($unsigned >= $start && $unsigned <= $end) {
                return false;
            }
        }

        return true;
    }

    /**
     * Detects proxy loops using incoming Via or X-PapiHost-Proxy-Hop headers.
     *
     * @param array<string, mixed> $server
     */
    public static function detectProxyLoop(array $server): bool
    {
        $via = strtolower(trim((string) ($server['HTTP_VIA'] ?? '')));
        if ($via !== '' && str_contains($via, self::PROXY_VIA_MARKER)) {
            return true;
        }

        $hop = (int) ($server['HTTP_X_PAPIHOST_PROXY_HOP'] ?? 0);
        return $hop >= 1;
    }

    /**
     * @return string[]
     */
    private static function resolveHostIps(string $host): array
    {
        $ips = [];

        if (function_exists('dns_get_record')) {
            $records = @dns_get_record($host, DNS_A | DNS_AAAA);
            if (is_array($records)) {
                foreach ($records as $record) {
                    if (!is_array($record)) {
                        continue;
                    }
                    if (isset($record['ip']) && is_string($record['ip'])) {
                        $ips[] = $record['ip'];
                    } elseif (isset($record['ipv6']) && is_string($record['ipv6'])) {
                        $ips[] = $record['ipv6'];
                    }
                }
            }
        }

        if ($ips === [] && function_exists('gethostbynamel')) {
            $v4 = @gethostbynamel($host);
            if (is_array($v4)) {
                foreach ($v4 as $ip) {
                    if (is_string($ip)) {
                        $ips[] = $ip;
                    }
                }
            }
        }

        return array_values(array_unique($ips));
    }
}
