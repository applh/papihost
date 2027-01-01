<?php
declare(strict_types=1);

namespace PapiHost\Core;

/**
 * Pure, zero-dependency magic-byte and active-content validator for streaming
 * binary VFS uploads (inspects only the first 512 bytes of the incoming stream).
 *
 * Enforces:
 * 1. Executable rejection (ELF, PE/MZ, Mach-O, Java class, shebangs, PHP tags) -> 415 EXECUTABLE_REJECTED
 * 2. Active web content blocking (HTML, XHTML, SVG, JS, PHP, Flash, XSL)      -> 415 ACTIVE_CONTENT_BLOCKED
 * 3. Binary MIME/extension anti-spoofing (images, audio, video, PDF, ZIP, GZ) -> 415 MIME_MISMATCH
 */
final class BinaryUploadValidator
{
    public const SNIFF_BYTES = 512;

    private function __construct()
    {
    }

    /** @var array<string, true> */
    private const BLOCKED_EXECUTABLE_EXTENSIONS = [
        'exe' => true,
        'dll' => true,
        'so' => true,
        'dylib' => true,
        'elf' => true,
        'com' => true,
        'scr' => true,
        'msi' => true,
        'bat' => true,
        'cmd' => true,
        'ps1' => true,
        'sh' => true,
        'bash' => true,
        'zsh' => true,
        'csh' => true,
        'ksh' => true,
        'appimage' => true,
        'deb' => true,
        'rpm' => true,
        'jar' => true,
        'class' => true,
        'bin' => false,
    ];

    /** @var array<string, true> */
    private const ACTIVE_WEB_MIMES = [
        'text/html' => true,
        'application/xhtml+xml' => true,
        'image/svg+xml' => true,
        'application/javascript' => true,
        'text/javascript' => true,
        'application/x-javascript' => true,
        'application/ecmascript' => true,
        'text/ecmascript' => true,
        'application/x-httpd-php' => true,
        'text/x-php' => true,
        'application/x-php' => true,
        'application/x-shockwave-flash' => true,
        'text/xsl' => true,
        'application/mathml+xml' => true,
        'multipart/related' => true,
        'message/rfc822' => true,
    ];

    /** @var array<string, true> */
    private const ACTIVE_WEB_EXTENSIONS = [
        'html' => true,
        'htm' => true,
        'xhtml' => true,
        'shtml' => true,
        'svg' => true,
        'svgz' => true,
        'js' => true,
        'mjs' => true,
        'cjs' => true,
        'jsx' => true,
        'php' => true,
        'phtml' => true,
        'phar' => true,
        'php5' => true,
        'php7' => true,
        'php8' => true,
        'jsp' => true,
        'asp' => true,
        'aspx' => true,
        'swf' => true,
        'hta' => true,
        'mhtml' => true,
        'mht' => true,
        'xsl' => true,
        'xslt' => true,
    ];

    /** @var array<string, string> */
    private const BINARY_EXTENSION_MIMES = [
        'png' => 'image/png',
        'jpg' => 'image/jpeg',
        'jpeg' => 'image/jpeg',
        'jpe' => 'image/jpeg',
        'gif' => 'image/gif',
        'webp' => 'image/webp',
        'avif' => 'image/avif',
        'heic' => 'image/heic',
        'heif' => 'image/heic',
        'bmp' => 'image/bmp',
        'ico' => 'image/x-icon',
        'pdf' => 'application/pdf',
        'zip' => 'application/zip',
        'gz' => 'application/gzip',
        'gzip' => 'application/gzip',
        'mp3' => 'audio/mpeg',
        'wav' => 'audio/wav',
        'ogg' => 'audio/ogg',
        'oga' => 'audio/ogg',
        'ogv' => 'video/ogg',
        'flac' => 'audio/flac',
        'm4a' => 'audio/mp4',
        'mp4' => 'video/mp4',
        'm4v' => 'video/mp4',
        'mov' => 'video/quicktime',
        'webm' => 'video/webm',
        'mkv' => 'video/x-matroska',
        'avi' => 'video/x-msvideo',
    ];

    /** @var array<string, string> */
    private const SAFE_TEXT_EXTENSION_MIMES = [
        'txt' => 'text/plain',
        'md' => 'text/markdown',
        'json' => 'application/json',
        'jsonl' => 'application/x-ndjson',
        'ndjson' => 'application/x-ndjson',
        'csv' => 'text/csv',
        'tsv' => 'text/tab-separated-values',
        'yaml' => 'text/yaml',
        'yml' => 'text/yaml',
        'toml' => 'application/toml',
        'ini' => 'text/plain',
        'log' => 'text/plain',
        'css' => 'text/css',
        'sql' => 'application/sql',
        'wasm' => 'application/wasm',
        'woff' => 'font/woff',
        'woff2' => 'font/woff2',
        'ttf' => 'font/ttf',
        'otf' => 'font/otf',
    ];

    /**
     * Inspects the first up to 512 bytes of an upload alongside its target VFS path
     * and optional declared Content-Type header.
     *
     * @return array{
     *     ok: bool,
     *     http_status?: int,
     *     code?: string,
     *     error?: string,
     *     detected_mime: ?string,
     *     effective_mime?: string,
     *     is_binary_family?: bool
     * }
     */
    public static function inspect(
        string $headBytes,
        string $virtualPath,
        ?string $declaredContentType = null
    ): array {
        $head = strlen($headBytes) > self::SNIFF_BYTES
            ? substr($headBytes, 0, self::SNIFF_BYTES)
            : $headBytes;

        $ext = strtolower(pathinfo($virtualPath, PATHINFO_EXTENSION));
        $declared = self::normalizeMime($declaredContentType);

        // 1. Reject executable file extensions and binary/script executable signatures
        if ($ext !== '' && ($ext !== 'bin') && isset(self::BLOCKED_EXECUTABLE_EXTENSIONS[$ext]) && self::BLOCKED_EXECUTABLE_EXTENSIONS[$ext] === true) {
            return [
                'ok' => false,
                'http_status' => 415,
                'code' => 'EXECUTABLE_REJECTED',
                'error' => sprintf('Executable file extension ".%s" is blocked on streaming VFS uploads.', $ext),
                'detected_mime' => null,
            ];
        }

        $execReason = self::detectExecutableSignature($head);
        if ($execReason !== null) {
            return [
                'ok' => false,
                'http_status' => 415,
                'code' => 'EXECUTABLE_REJECTED',
                'error' => sprintf('Executable or server-side script payload rejected (%s).', $execReason),
                'detected_mime' => 'application/x-executable',
            ];
        }

        // 2. Reject active web content by declared MIME, file extension, or leading markup sniffing
        if ($declared !== null && isset(self::ACTIVE_WEB_MIMES[$declared])) {
            return [
                'ok' => false,
                'http_status' => 415,
                'code' => 'ACTIVE_CONTENT_BLOCKED',
                'error' => sprintf('Active web Content-Type "%s" is blocked on streaming VFS uploads.', $declared),
                'detected_mime' => $declared,
            ];
        }

        if ($ext !== '' && isset(self::ACTIVE_WEB_EXTENSIONS[$ext])) {
            return [
                'ok' => false,
                'http_status' => 415,
                'code' => 'ACTIVE_CONTENT_BLOCKED',
                'error' => sprintf('Active web file extension ".%s" is blocked on streaming VFS uploads.', $ext),
                'detected_mime' => null,
            ];
        }

        $activeMarkup = self::detectActiveMarkup($head);
        if ($activeMarkup !== null) {
            return [
                'ok' => false,
                'http_status' => 415,
                'code' => 'ACTIVE_CONTENT_BLOCKED',
                'error' => sprintf('Active web markup detected in upload header (%s) and blocked.', $activeMarkup),
                'detected_mime' => $activeMarkup,
            ];
        }

        // 3. Magic-byte sniffing for multimedia and archive binary families
        $sniffed = self::sniffMagicMime($head);
        $extBinaryMime = $ext !== '' ? (self::BINARY_EXTENSION_MIMES[$ext] ?? null) : null;
        $declaredIsBinary = $declared !== null && self::isCheckedBinaryMime($declared);

        if ($declaredIsBinary) {
            if ($sniffed === null || !self::areMimesCompatible($declared, $sniffed)) {
                return [
                    'ok' => false,
                    'http_status' => 415,
                    'code' => 'MIME_MISMATCH',
                    'error' => sprintf(
                        'Declared Content-Type "%s" does not match magic-byte signature (%s).',
                        $declared,
                        $sniffed ?? 'unrecognized/non-matching bytes'
                    ),
                    'detected_mime' => $sniffed,
                ];
            }
        }

        if ($extBinaryMime !== null) {
            if ($sniffed === null || !self::areMimesCompatible($extBinaryMime, $sniffed)) {
                return [
                    'ok' => false,
                    'http_status' => 415,
                    'code' => 'MIME_MISMATCH',
                    'error' => sprintf(
                        'File extension ".%s" (%s) does not match magic-byte signature (%s).',
                        $ext,
                        $extBinaryMime,
                        $sniffed ?? 'unrecognized/non-matching bytes'
                    ),
                    'detected_mime' => $sniffed,
                ];
            }
        }

        $effectiveMime = $sniffed
            ?? ($declared !== null && $declared !== 'application/octet-stream' ? $declared : null)
            ?? ($ext !== '' ? (self::SAFE_TEXT_EXTENSION_MIMES[$ext] ?? null) : null)
            ?? 'application/octet-stream';

        return [
            'ok' => true,
            'detected_mime' => $sniffed,
            'effective_mime' => $effectiveMime,
            'is_binary_family' => $sniffed !== null,
        ];
    }

    /**
     * Normalizes an HTTP Content-Type header to its lowercase essence (stripping parameters).
     */
    public static function normalizeMime(?string $raw): ?string
    {
        if ($raw === null) {
            return null;
        }
        $essence = strtolower(trim(explode(';', $raw, 2)[0]));
        if ($essence === '' || preg_match('/^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/D', $essence) !== 1) {
            return null;
        }
        return $essence;
    }

    /**
     * Detects ELF, Windows PE/MZ, Mach-O, Java class, Unix shebang, or PHP script signatures.
     */
    public static function detectExecutableSignature(string $head): ?string
    {
        $len = strlen($head);
        if ($len === 0) {
            return null;
        }

        if ($len >= 4 && str_starts_with($head, "\x7FELF")) {
            return 'ELF binary';
        }
        if ($len >= 2 && str_starts_with($head, 'MZ')) {
            return 'PE/MZ executable';
        }
        if ($len >= 4) {
            $magic4 = substr($head, 0, 4);
            if (
                $magic4 === "\xFE\xED\xFA\xCE" ||
                $magic4 === "\xFE\xED\xFA\xCF" ||
                $magic4 === "\xCE\xFA\xED\xFE" ||
                $magic4 === "\xCF\xFA\xED\xFE"
            ) {
                return 'Mach-O executable';
            }
            if ($magic4 === "\xCA\xFE\xBA\xBE") {
                return 'Mach-O Universal / Java class binary';
            }
        }
        if ($len >= 2 && str_starts_with($head, '#!')) {
            return 'Unix shebang script';
        }

        $trimmed = self::stripBomAndLeadingWhitespace($head);
        if (preg_match('/^<\?(?:php\b|=)/i', $trimmed) === 1) {
            return 'PHP script tag';
        }

        return null;
    }

    /**
     * Detects leading HTML, SVG, or script-bearing XML active markup in the first 512 bytes.
     */
    public static function detectActiveMarkup(string $head): ?string
    {
        $trimmed = self::stripBomAndLeadingWhitespace($head);
        if ($trimmed === '') {
            return null;
        }

        if (preg_match('/^<svg(?:\s|>|\/)/i', $trimmed) === 1) {
            return 'image/svg+xml';
        }

        if (preg_match('/^<(?:!doctype\s+html\b|html(?:\s|>)|head(?:\s|>)|body(?:\s|>)|script(?:\s|>)|iframe(?:\s|>)|object(?:\s|>)|embed(?:\s|>))/i', $trimmed) === 1) {
            return 'text/html';
        }

        if (str_starts_with(strtolower($trimmed), '<?xml')) {
            if (preg_match('/<svg(?:\s|>|\/)|http:\/\/www\.w3\.org\/2000\/svg/i', $trimmed) === 1) {
                return 'image/svg+xml';
            }
            if (preg_match('/<!doctype\s+html\b|<html(?:\s|>)|<script(?:\s|>)|http:\/\/www\.w3\.org\/1999\/xhtml/i', $trimmed) === 1) {
                return 'application/xhtml+xml';
            }
        }

        return null;
    }

    /**
     * Sniffs canonical multimedia / archive MIME type from leading magic bytes.
     */
    public static function sniffMagicMime(string $head): ?string
    {
        $len = strlen($head);
        if ($len < 3) {
            return null;
        }

        if ($len >= 8 && str_starts_with($head, "\x89PNG\r\n\x1A\n")) {
            return 'image/png';
        }
        if (str_starts_with($head, "\xFF\xD8\xFF")) {
            return 'image/jpeg';
        }
        if ($len >= 6 && (str_starts_with($head, 'GIF87a') || str_starts_with($head, 'GIF89a'))) {
            return 'image/gif';
        }
        if ($len >= 12 && str_starts_with($head, 'RIFF')) {
            $fourcc = substr($head, 8, 4);
            if ($fourcc === 'WEBP') {
                return 'image/webp';
            }
            if ($fourcc === 'WAVE') {
                return 'audio/wav';
            }
            if ($fourcc === 'AVI ') {
                return 'video/x-msvideo';
            }
        }
        if ($len >= 14 && str_starts_with($head, 'BM')) {
            $dibSize = unpack('V', substr($head, 14, 4) . "\x00\x00\x00\x00");
            if (is_array($dibSize) && in_array($dibSize[1], [12, 40, 52, 56, 108, 124], true)) {
                return 'image/bmp';
            }
        }
        if ($len >= 4 && str_starts_with($head, "\x00\x00\x01\x00")) {
            return 'image/x-icon';
        }
        if ($len >= 5 && str_starts_with($head, '%PDF-')) {
            return 'application/pdf';
        }
        if ($len >= 4 && (str_starts_with($head, "PK\x03\x04") || str_starts_with($head, "PK\x05\x06") || str_starts_with($head, "PK\x07\x08"))) {
            return 'application/zip';
        }
        if (str_starts_with($head, "\x1F\x8B")) {
            return 'application/gzip';
        }
        if ($len >= 4 && str_starts_with($head, 'OggS')) {
            return 'audio/ogg';
        }
        if ($len >= 4 && str_starts_with($head, 'fLaC')) {
            return 'audio/flac';
        }
        if ($len >= 4 && str_starts_with($head, "\x1A\x45\xDF\xA3")) {
            return 'video/webm';
        }
        if (str_starts_with($head, 'ID3')) {
            return 'audio/mpeg';
        }
        if ($len >= 3 && ord($head[0]) === 0xFF) {
            $b1 = ord($head[1]);
            if (($b1 & 0xE0) === 0xE0 && ($b1 & 0x18) !== 0x08 && ($b1 & 0x06) !== 0x00) {
                return 'audio/mpeg';
            }
        }
        if ($len >= 12 && substr($head, 4, 4) === 'ftyp') {
            $brand = substr($head, 8, 4);
            if ($brand === 'avif' || $brand === 'avis') {
                return 'image/avif';
            }
            if ($brand === 'heic' || $brand === 'heix' || $brand === 'mif1' || $brand === 'msf1') {
                return 'image/heic';
            }
            if ($brand === 'M4A ' || $brand === 'M4B ') {
                return 'audio/mp4';
            }
            if ($brand === 'qt  ') {
                return 'video/quicktime';
            }
            return 'video/mp4';
        }

        return null;
    }

    public static function isCheckedBinaryMime(string $mime): bool
    {
        return str_starts_with($mime, 'image/')
            || str_starts_with($mime, 'audio/')
            || str_starts_with($mime, 'video/')
            || $mime === 'application/pdf'
            || $mime === 'application/zip'
            || $mime === 'application/x-zip-compressed'
            || $mime === 'application/gzip'
            || $mime === 'application/x-gzip';
    }

    public static function areMimesCompatible(string $expected, string $actual): bool
    {
        if ($expected === $actual) {
            return true;
        }

        $compatGroups = [
            ['image/jpeg', 'image/jpg'],
            ['image/x-icon', 'image/vnd.microsoft.icon'],
            ['audio/wav', 'audio/x-wav', 'audio/wave', 'audio/vnd.wave'],
            ['audio/mpeg', 'audio/mp3'],
            ['audio/ogg', 'video/ogg', 'application/ogg'],
            ['video/webm', 'audio/webm', 'video/x-matroska', 'audio/x-matroska'],
            ['video/mp4', 'audio/mp4', 'video/quicktime'],
            ['application/zip', 'application/x-zip-compressed'],
            ['application/gzip', 'application/x-gzip'],
        ];

        foreach ($compatGroups as $group) {
            if (in_array($expected, $group, true) && in_array($actual, $group, true)) {
                return true;
            }
        }

        return false;
    }

    /**
     * Canonical sorted list of file extensions rejected for workspace VFS/binary uploads
     * (blocked executable extensions plus active web content extensions).
     *
     * @return string[]
     */
    public static function disallowedExtensions(): array
    {
        $blocked = [];
        foreach (self::BLOCKED_EXECUTABLE_EXTENSIONS as $ext => $isBlocked) {
            if ($isBlocked === true) {
                $blocked[$ext] = true;
            }
        }
        foreach (self::ACTIVE_WEB_EXTENSIONS as $ext => $isBlocked) {
            if ($isBlocked === true) {
                $blocked[$ext] = true;
            }
        }
        $list = array_keys($blocked);
        sort($list, SORT_STRING);
        return $list;
    }

    private static function stripBomAndLeadingWhitespace(string $bytes): string
    {
        if (str_starts_with($bytes, "\xEF\xBB\xBF")) {
            $bytes = substr($bytes, 3);
        }
        return ltrim($bytes, " \t\r\n\0\x0B");
    }
}
