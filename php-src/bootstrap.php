<?php
declare(strict_types=1);

/**
 * PapiHost Agent Bootstrap (Private — Outside Document Root)
 *
 * Registers the PSR-4 autoloader for PapiHost\ classes and resolves
 * the confidential configuration file located outside public/.
 */

namespace PapiHost;

if (!defined('PAPIHOST_ROOT')) {
    define('PAPIHOST_ROOT', __DIR__);
    define('PAPIHOST_PUBLIC_DIR', __DIR__ . '/public');
    define('PAPIHOST_CONFIG_DIR', __DIR__ . '/config');
    define('PAPIHOST_STORAGE_DIR', __DIR__ . '/storage');
    define('PAPIHOST_SRC_DIR', __DIR__ . '/src');
    define('PAPIHOST_BIN_DIR', __DIR__ . '/bin');

    spl_autoload_register(static function (string $class): void {
        $prefix = 'PapiHost\\';
        if (!str_starts_with($class, $prefix)) {
            return;
        }
        $relative = str_replace('\\', DIRECTORY_SEPARATOR, substr($class, strlen($prefix)));
        $file = PAPIHOST_SRC_DIR . DIRECTORY_SEPARATOR . $relative . '.php';
        if (is_file($file)) {
            require_once $file;
        }
    });
}

/**
 * Resolves the confidential configuration file path.
 * Supports an optional PAPIHOST_CONFIG_PATH environment variable override.
 */
function resolveConfigPath(): string
{
    $envPath = getenv('PAPIHOST_CONFIG_PATH');
    if (is_string($envPath) && trim($envPath) !== '') {
        return trim($envPath);
    }
    return PAPIHOST_CONFIG_DIR . DIRECTORY_SEPARATOR . 'config.php';
}

function isConfigured(): bool
{
    return is_file(resolveConfigPath());
}

/**
 * Loads and validates the confidential configuration array.
 *
 * @return array<string, mixed>
 * @throws \RuntimeException With HTTP-friendly error code (503 if missing, 500 if invalid).
 */
function loadConfig(): array
{
    $configPath = resolveConfigPath();
    if (!is_file($configPath)) {
        throw new \RuntimeException(
            'Missing config/config.php. Copy config/config.example.php to config/config.php and configure your API key and HMAC secret.',
            503
        );
    }

    /** @var mixed $config */
    $config = require $configPath;
    if (!is_array($config)) {
        throw new \RuntimeException('Invalid config/config.php format.', 500);
    }

    return $config;
}
