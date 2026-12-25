<?php
declare(strict_types=1);

/**
 * PapiHost Plugin Ed25519 Signing CLI Helper (requires PHP 8.1+ with ext-sodium).
 *
 * Usage:
 *   php bin/plugin_sign.php keygen
 *   php bin/plugin_sign.php sign <path-to-plugin.zip> <base64-or-hex-secret-key>
 *   php bin/plugin_sign.php verify <path-to-plugin.zip> <base64-or-hex-signature> <base64-or-hex-public-key>
 */

if (PHP_SAPI !== 'cli') {
    http_response_code(403);
    exit("CLI only.\n");
}

if (!function_exists('sodium_crypto_sign_keypair')) {
    fwrite(STDERR, "Error: PHP sodium extension (ext-sodium) is required.\n");
    exit(1);
}

$cmd = $argv[1] ?? '';

$decodeBytes = static function (string $value, int $expectedLen): ?string {
    $clean = preg_replace('/\s+/', '', trim($value)) ?? '';
    if (strlen($clean) === $expectedLen * 2 && ctype_xdigit($clean)) {
        $bin = hex2bin($clean);
        return is_string($bin) && strlen($bin) === $expectedLen ? $bin : null;
    }
    $bin = base64_decode($clean, true);
    return is_string($bin) && strlen($bin) === $expectedLen ? $bin : null;
};

if ($cmd === 'keygen') {
    $kp = sodium_crypto_sign_keypair();
    $pub = sodium_crypto_sign_publickey($kp);
    $sec = sodium_crypto_sign_secretkey($kp);
    $out = [
        'algorithm' => 'Ed25519',
        'public_key_base64' => base64_encode($pub),
        'secret_key_base64' => base64_encode($sec),
        'fingerprint' => substr(hash('sha256', $pub), 0, 16),
        'config_snippet' => [
            'plugins' => [
                'signing' => [
                    'require_signature' => true,
                    'trusted_public_keys' => [
                        'release-key-1' => base64_encode($pub),
                    ],
                ],
            ],
        ],
    ];
    echo json_encode($out, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES) . "\n";
    exit(0);
}

if ($cmd === 'sign') {
    $zipFile = $argv[2] ?? '';
    $secInput = $argv[3] ?? (getenv('PAPIHOST_PLUGIN_SIGNING_SECRET') ?: '');
    if ($zipFile === '' || !is_file($zipFile) || $secInput === '') {
        fwrite(STDERR, "Usage: php bin/plugin_sign.php sign <plugin.zip> <secret_key_base64_or_hex>\n");
        exit(1);
    }
    $sec = $decodeBytes($secInput, SODIUM_CRYPTO_SIGN_SECRETKEYBYTES);
    if ($sec === null) {
        fwrite(STDERR, "Error: Invalid Ed25519 secret key (expected 64-byte base64 or 128-char hex).\n");
        exit(1);
    }
    $bytes = file_get_contents($zipFile);
    if (!is_string($bytes)) {
        fwrite(STDERR, "Error: Failed to read archive.\n");
        exit(1);
    }
    $sig = sodium_crypto_sign_detached($bytes, $sec);
    $out = [
        'file' => basename($zipFile),
        'bytes' => strlen($bytes),
        'sha256' => hash('sha256', $bytes),
        'signature_base64' => base64_encode($sig),
        'signature_hex' => bin2hex($sig),
    ];
    echo json_encode($out, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES) . "\n";
    exit(0);
}

if ($cmd === 'verify') {
    $zipFile = $argv[2] ?? '';
    $sigInput = $argv[3] ?? '';
    $pubInput = $argv[4] ?? '';
    if ($zipFile === '' || !is_file($zipFile) || $sigInput === '' || $pubInput === '') {
        fwrite(STDERR, "Usage: php bin/plugin_sign.php verify <plugin.zip> <signature> <public_key>\n");
        exit(1);
    }
    $sig = $decodeBytes($sigInput, SODIUM_CRYPTO_SIGN_BYTES);
    $pub = $decodeBytes($pubInput, SODIUM_CRYPTO_SIGN_PUBLICKEYBYTES);
    if ($sig === null || $pub === null) {
        fwrite(STDERR, "Error: Invalid Ed25519 signature or public key format.\n");
        exit(1);
    }
    $bytes = file_get_contents($zipFile);
    $ok = is_string($bytes) && sodium_crypto_sign_verify_detached($sig, $bytes, $pub);
    echo json_encode([
        'ok' => $ok,
        'file' => basename($zipFile),
        'sha256' => is_string($bytes) ? hash('sha256', $bytes) : '',
        'fingerprint' => substr(hash('sha256', $pub), 0, 16),
    ], JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES) . "\n";
    exit($ok ? 0 : 2);
}

fwrite(STDERR, "Commands:\n  keygen\n  sign <plugin.zip> <secret_key>\n  verify <plugin.zip> <signature> <public_key>\n");
exit(1);
