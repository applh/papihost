<?php
declare(strict_types=1);

namespace PapiHost\Plugins;

/**
 * Dual-mode Ed25519 detached signature verifier for plugin ZIP archives.
 *
 * Uses PHP's native ext-sodium (`sodium_crypto_sign_verify_detached`) with zero
 * external dependencies:
 *   - If a signature is supplied, it MUST verify cryptographically against a configured
 *     trusted Ed25519 public key (otherwise the archive is rejected immediately).
 *   - If no signature is supplied and `plugins.signing.require_signature` is true
 *     (recommended in production), the archive is rejected.
 *   - If no signature is supplied and `require_signature` is false (dev/staging),
 *     verification passes with status `unsigned` (SHA-256 checks still apply).
 */
final class PluginSignatureVerifier
{
    private readonly bool $requireSignature;
    /** @var array<string, string> Map of key_id => raw 32-byte Ed25519 public key */
    private readonly array $trustedKeys;

    /**
     * @param array<string, mixed> $config
     */
    public function __construct(array $config)
    {
        $pluginCfg = is_array($config['plugins'] ?? null) ? $config['plugins'] : [];
        $signingCfg = is_array($pluginCfg['signing'] ?? null) ? $pluginCfg['signing'] : [];

        $this->requireSignature = !empty($signingCfg['require_signature']);
        $rawKeys = is_array($signingCfg['trusted_public_keys'] ?? null) ? $signingCfg['trusted_public_keys'] : [];

        $parsed = [];
        foreach ($rawKeys as $keyId => $encodedKey) {
            $cleanId = trim((string) $keyId);
            if ($cleanId === '' || !is_string($encodedKey) || trim($encodedKey) === '') {
                continue;
            }
            $binary = self::decodeBinaryKeyOrSig($encodedKey, 32);
            if ($binary !== null) {
                $parsed[$cleanId] = $binary;
            }
        }
        $this->trustedKeys = $parsed;
    }

    public function isSignatureRequired(): bool
    {
        return $this->requireSignature;
    }

    public static function isSodiumAvailable(): bool
    {
        return function_exists('sodium_crypto_sign_verify_detached');
    }

    /**
     * Returns public metadata about configured trusted keys (never secret material).
     *
     * @return array<int, array{key_id: string, fingerprint: string}>
     */
    public function listTrustedKeyMetadata(): array
    {
        $out = [];
        foreach ($this->trustedKeys as $keyId => $rawPub) {
            $out[] = [
                'key_id' => $keyId,
                'fingerprint' => substr(hash('sha256', $rawPub), 0, 16),
            ];
        }
        return $out;
    }

    /**
     * Verifies a plugin ZIP file on disk against an optional detached Ed25519 signature.
     *
     * @return array{
     *     status: 'verified'|'unsigned',
     *     verified: bool,
     *     required: bool,
     *     key_id: ?string,
     *     fingerprint: ?string
     * }
     */
    public function verifyFile(
        string $zipPath,
        ?string $encodedSignature = null,
        ?string $requestedKeyId = null
    ): array {
        $sigStr = trim((string) ($encodedSignature ?? ''));
        $keyIdHint = trim((string) ($requestedKeyId ?? ''));

        if ($sigStr === '') {
            if ($this->requireSignature) {
                throw new \InvalidArgumentException(
                    'A valid Ed25519 detached signature is required on this host (plugins.signing.require_signature = true).'
                );
            }
            return [
                'status' => 'unsigned',
                'verified' => false,
                'required' => false,
                'key_id' => null,
                'fingerprint' => null,
            ];
        }

        if (!self::isSodiumAvailable()) {
            throw new \RuntimeException('PHP sodium extension is required to verify Ed25519 plugin signatures.');
        }

        if ($this->trustedKeys === []) {
            throw new \RuntimeException(
                'No valid Ed25519 public keys are configured in plugins.signing.trusted_public_keys.'
            );
        }

        $sigBytes = self::decodeBinaryKeyOrSig($sigStr, 64);
        if ($sigBytes === null) {
            throw new \InvalidArgumentException(
                'Invalid Ed25519 signature format. Expected 64-byte base64 or 128-character hex digest.'
            );
        }

        if (!is_file($zipPath)) {
            throw new \InvalidArgumentException('Archive file not found for signature verification.');
        }

        $payload = @file_get_contents($zipPath);
        if (!is_string($payload) || $payload === '') {
            throw new \RuntimeException('Unable to read plugin archive bytes for signature verification.');
        }

        if ($keyIdHint !== '') {
            if (!isset($this->trustedKeys[$keyIdHint])) {
                throw new \InvalidArgumentException(
                    sprintf("Signing key_id '%s' is not in plugins.signing.trusted_public_keys.", $keyIdHint)
                );
            }
            $pub = $this->trustedKeys[$keyIdHint];
            if (!sodium_crypto_sign_verify_detached($sigBytes, $payload, $pub)) {
                throw new \InvalidArgumentException(
                    sprintf("Ed25519 signature verification failed for key_id '%s'.", $keyIdHint)
                );
            }
            return [
                'status' => 'verified',
                'verified' => true,
                'required' => $this->requireSignature,
                'key_id' => $keyIdHint,
                'fingerprint' => substr(hash('sha256', $pub), 0, 16),
            ];
        }

        foreach ($this->trustedKeys as $keyId => $pub) {
            if (sodium_crypto_sign_verify_detached($sigBytes, $payload, $pub)) {
                return [
                    'status' => 'verified',
                    'verified' => true,
                    'required' => $this->requireSignature,
                    'key_id' => $keyId,
                    'fingerprint' => substr(hash('sha256', $pub), 0, 16),
                ];
            }
        }

        throw new \InvalidArgumentException(
            'Ed25519 signature did not match any trusted public key in plugins.signing.trusted_public_keys.'
        );
    }

    /**
     * Decodes a base64, base64url, or hex-encoded binary key/signature of exact expected length.
     */
    public static function decodeBinaryKeyOrSig(string $encoded, int $expectedBytes): ?string
    {
        $clean = preg_replace('/\s+/', '', trim($encoded)) ?? '';
        if ($clean === '') {
            return null;
        }

        if (strlen($clean) === $expectedBytes * 2 && ctype_xdigit($clean)) {
            $bin = hex2bin($clean);
            return is_string($bin) && strlen($bin) === $expectedBytes ? $bin : null;
        }

        // Support standard base64 and URL-safe base64
        $normalized = strtr($clean, '-_', '+/');
        $pad = strlen($normalized) % 4;
        if ($pad > 0) {
            $normalized .= str_repeat('=', 4 - $pad);
        }
        $bin = base64_decode($normalized, true);
        return is_string($bin) && strlen($bin) === $expectedBytes ? $bin : null;
    }
}
