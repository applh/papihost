<?php
declare(strict_types=1);

namespace PapiHost\Core;

/**
 * Hardened outbound PHP cURL client with mandatory IP pinning and response size caps.
 *
 * Expects callers to validate the target URL and resolve a verified public IP via
 * `ProxySecurityGuard::resolveAndValidateTarget()` before calling `send()`. Enforces:
 *  - No redirects (`CURLOPT_FOLLOWLOCATION => false`)
 *  - HTTP/HTTPS protocols only (`CURLOPT_PROTOCOLS`, `CURLOPT_REDIR_PROTOCOLS`)
 *  - Strict TLS certificate and hostname verification
 *  - `CURLOPT_RESOLVE` IP pinning preventing DNS rebinding
 *  - Incremental `CURLOPT_WRITEFUNCTION` byte cap preventing memory exhaustion
 */
final class HardenedHttpClient
{
    public const DEFAULT_CONNECT_TIMEOUT_SEC = 5;
    public const DEFAULT_TIMEOUT_SEC = 12;
    public const DEFAULT_MAX_BYTES = 5 * 1024 * 1024; // 5 MB

    private function __construct()
    {
    }

    /**
     * Executes an IP-pinned HTTP(S) request.
     *
     * @param array{
     *   method?: string,
     *   url: string,
     *   host: string,
     *   port: int,
     *   pinned_ip: string,
     *   headers?: string[],
     *   body?: ?string,
     *   connect_timeout_sec?: int,
     *   timeout_sec?: int,
     *   max_bytes?: int,
     *   truncate_on_max_bytes?: bool,
     *   auto_decompress?: bool
     * } $request
     * @return array{status: int, headers: array<string, string>, body: string, truncated: bool}
     * @throws \RuntimeException With code 504 on timeout or 502 on connection/size errors.
     */
    public static function send(array $request): array
    {
        if (!function_exists('curl_init')) {
            throw new \RuntimeException('PHP cURL extension is required for outbound HTTP requests.', 502);
        }

        $url = (string) ($request['url'] ?? '');
        $ch = curl_init($url);
        if ($ch === false) {
            throw new \RuntimeException('Failed to initialize cURL session.', 502);
        }

        $method = strtoupper(trim((string) ($request['method'] ?? 'GET')));
        $timeoutSec = max(1, min(30, (int) ($request['timeout_sec'] ?? self::DEFAULT_TIMEOUT_SEC)));
        $connectTimeoutSec = max(
            1,
            min($timeoutSec, (int) ($request['connect_timeout_sec'] ?? self::DEFAULT_CONNECT_TIMEOUT_SEC))
        );
        $maxBytes = max(1024, min(20 * 1024 * 1024, (int) ($request['max_bytes'] ?? self::DEFAULT_MAX_BYTES)));
        $truncateOnMaxBytes = ($request['truncate_on_max_bytes'] ?? false) === true;
        $autoDecompress = ($request['auto_decompress'] ?? true) === true;

        $responseHeaders = [];
        $bodyBuffer = '';
        $receivedBytes = 0;
        $exceededLimit = false;

        $resolveEntry = sprintf(
            '%s:%d:%s',
            (string) $request['host'],
            (int) $request['port'],
            (string) $request['pinned_ip']
        );

        $options = [
            CURLOPT_RETURNTRANSFER => false,
            CURLOPT_FOLLOWLOCATION => false,
            CURLOPT_MAXREDIRS => 0,
            CURLOPT_CONNECTTIMEOUT => $connectTimeoutSec,
            CURLOPT_TIMEOUT => $timeoutSec,
            CURLOPT_PROTOCOLS => CURLPROTO_HTTP | CURLPROTO_HTTPS,
            CURLOPT_REDIR_PROTOCOLS => CURLPROTO_HTTP | CURLPROTO_HTTPS,
            CURLOPT_RESOLVE => [$resolveEntry],
            CURLOPT_HTTPHEADER => is_array($request['headers'] ?? null) ? $request['headers'] : [],
            CURLOPT_SSL_VERIFYPEER => true,
            CURLOPT_SSL_VERIFYHOST => 2,
            CURLOPT_HEADERFUNCTION => static function ($curl, string $headerLine) use (&$responseHeaders): int {
                $len = strlen($headerLine);
                $colon = strpos($headerLine, ':');
                if ($colon !== false) {
                    $name = trim(substr($headerLine, 0, $colon));
                    $value = trim(substr($headerLine, $colon + 1));
                    if ($name !== '' && preg_match('/[\x00-\x1F\x7F]/', $value) !== 1) {
                        $responseHeaders[$name] = $value;
                    }
                }
                return $len;
            },
            CURLOPT_WRITEFUNCTION => static function ($curl, string $chunk) use (&$bodyBuffer, &$receivedBytes, $maxBytes, $truncateOnMaxBytes, &$exceededLimit): int {
                $len = strlen($chunk);
                if ($receivedBytes + $len > $maxBytes) {
                    if ($truncateOnMaxBytes) {
                        $remaining = $maxBytes - $receivedBytes;
                        if ($remaining > 0) {
                            $bodyBuffer .= substr($chunk, 0, $remaining);
                            $receivedBytes += $remaining;
                        }
                    }
                    $exceededLimit = true;
                    return 0; // Abort transfer immediately
                }
                $receivedBytes += $len;
                $bodyBuffer .= $chunk;
                return $len;
            },
        ];

        if ($autoDecompress) {
            $options[CURLOPT_ENCODING] = '';
        }

        if ($method === 'HEAD') {
            $options[CURLOPT_NOBODY] = true;
        } elseif ($method === 'POST') {
            $options[CURLOPT_POST] = true;
            $options[CURLOPT_POSTFIELDS] = (string) ($request['body'] ?? '');
        } elseif ($method !== 'GET') {
            $options[CURLOPT_CUSTOMREQUEST] = $method;
            if (array_key_exists('body', $request) && $request['body'] !== null) {
                $options[CURLOPT_POSTFIELDS] = (string) $request['body'];
            }
        }

        curl_setopt_array($ch, $options);
        $ok = curl_exec($ch);
        $errno = curl_errno($ch);
        $errMsg = curl_error($ch);
        $status = (int) curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
        unset($ch);

        if ($exceededLimit && !$truncateOnMaxBytes) {
            throw new \RuntimeException(
                sprintf('Upstream response exceeded maximum allowed size (%d bytes).', $maxBytes),
                502
            );
        }

        if ($ok === false && !($exceededLimit && $truncateOnMaxBytes && $errno === CURLE_WRITE_ERROR)) {
            if ($errno === CURLE_OPERATION_TIMEDOUT) {
                throw new \RuntimeException('Upstream request timed out.', 504);
            }
            throw new \RuntimeException($errMsg !== '' ? $errMsg : 'Upstream connection failed.', 502);
        }

        return [
            'status' => $status,
            'headers' => $responseHeaders,
            'body' => $bodyBuffer,
            'truncated' => $exceededLimit,
        ];
    }
}
