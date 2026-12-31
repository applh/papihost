<?php
declare(strict_types=1);

namespace PapiHost\Plugins;

/**
 * Managed zero-Composer PSR-4 autoloader for installed PapiHost plugins.
 *
 * Enforces strict namespace isolation (`PapiHostPlugin\<PascalSlug>\`),
 * directory confinement inside each plugin's immutable version folder,
 * conflict detection across plugin versions, and clean `reset()` teardown.
 */
final class PluginAutoloader
{
    public const NAMESPACE_ROOT = 'PapiHostPlugin';

    /** @var array<string, array{slug: string, version: string, dir: string, real_plugin_dir: string}> */
    private array $prefixes = [];

    private ?\Closure $splHandler = null;
    private bool $splRegistered = false;

    /**
     * Converts a validated plugin slug (e.g. `my-shop-app`) into its canonical
     * PSR-4 namespace prefix (`PapiHostPlugin\MyShopApp\`).
     */
    public static function expectedNamespacePrefix(string $slug): string
    {
        $clean = strtolower(trim($slug));
        $parts = preg_split('/[-_]+/', $clean) ?: [];
        $pascal = '';
        foreach ($parts as $part) {
            if ($part !== '') {
                $pascal .= ucfirst($part);
            }
        }
        if ($pascal === '') {
            $pascal = 'Plugin';
        }
        if (ctype_digit($pascal[0])) {
            $pascal = 'P' . $pascal;
        }
        return self::NAMESPACE_ROOT . '\\' . $pascal . '\\';
    }

    /**
     * Validates that a declared PSR-4 namespace prefix belongs strictly to the
     * plugin's slug namespace (`PapiHostPlugin\<PascalSlug>\` or a valid sub-namespace
     * such as `PapiHostPlugin\<PascalSlug>\V2\`).
     */
    public static function isValidNamespacePrefixForSlug(string $slug, string $prefix): bool
    {
        $normalized = ltrim(trim($prefix), '\\');
        if ($normalized === '' || !str_ends_with($normalized, '\\')) {
            return false;
        }

        $expectedBase = self::expectedNamespacePrefix($slug);
        if (!str_starts_with($normalized, $expectedBase)) {
            return false;
        }

        $rest = substr($normalized, strlen($expectedBase));
        if ($rest === '') {
            return true;
        }

        $subSegments = explode('\\', rtrim($rest, '\\'));
        foreach ($subSegments as $seg) {
            if (preg_match('/^[A-Za-z_][A-Za-z0-9_]*$/', $seg) !== 1) {
                return false;
            }
        }

        return true;
    }

    /**
     * Registers validated PSR-4 namespace mappings for an installed plugin version.
     *
     * @param array<string, string> $psr4Map
     */
    public function registerPlugin(string $slug, string $version, string $realPluginDir, array $psr4Map): void
    {
        if ($psr4Map === []) {
            return;
        }

        $resolvedPluginDir = realpath($realPluginDir);
        if ($resolvedPluginDir === false || !is_dir($resolvedPluginDir) || is_link($resolvedPluginDir)) {
            throw new \RuntimeException(sprintf("Plugin '%s' directory could not be resolved for autoloading.", $slug));
        }

        foreach ($psr4Map as $rawPrefix => $rawRelDir) {
            $prefix = ltrim(trim((string) $rawPrefix), '\\');
            if (!self::isValidNamespacePrefixForSlug($slug, $prefix)) {
                throw new \InvalidArgumentException(sprintf(
                    "Plugin '%s' autoload prefix '%s' must be scoped under '%s'.",
                    $slug,
                    $prefix,
                    self::expectedNamespacePrefix($slug)
                ));
            }

            $relDir = trim(str_replace('\\', '/', trim((string) $rawRelDir)), '/');
            if ($relDir !== '') {
                if (str_contains($relDir, "\0") || str_contains($relDir, '..')) {
                    throw new \InvalidArgumentException(sprintf(
                        "Plugin '%s' autoload directory '%s' contains unsafe path traversal.",
                        $slug,
                        $relDir
                    ));
                }
                foreach (explode('/', $relDir) as $seg) {
                    if ($seg === '' || $seg === '.' || $seg === '..' || str_starts_with($seg, '.')) {
                        throw new \InvalidArgumentException(sprintf(
                            "Plugin '%s' autoload directory '%s' contains an invalid path segment.",
                            $slug,
                            $relDir
                        ));
                    }
                }
            }

            $candidateDir = $relDir === ''
                ? $resolvedPluginDir
                : $resolvedPluginDir . DIRECTORY_SEPARATOR . str_replace('/', DIRECTORY_SEPARATOR, $relDir);

            if (is_link($candidateDir)) {
                throw new \RuntimeException(sprintf("Plugin '%s' autoload directory '%s' must not be a symlink.", $slug, $relDir));
            }

            $realTargetDir = realpath($candidateDir);
            if (
                $realTargetDir === false
                || !is_dir($realTargetDir)
                || ($realTargetDir !== $resolvedPluginDir && !str_starts_with($realTargetDir, $resolvedPluginDir . DIRECTORY_SEPARATOR))
            ) {
                throw new \RuntimeException(sprintf(
                    "Plugin '%s' autoload directory '%s' does not exist inside the plugin package.",
                    $slug,
                    $relDir === '' ? '.' : $relDir
                ));
            }

            if (isset($this->prefixes[$prefix])) {
                $existing = $this->prefixes[$prefix];
                if ($existing['slug'] === $slug && $existing['dir'] === $realTargetDir) {
                    continue;
                }
                if ($existing['slug'] === $slug) {
                    throw new \RuntimeException(sprintf(
                        "Autoload namespace conflict for plugin '%s' prefix '%s' between versions %s and %s. Use versioned sub-namespaces (e.g. '%sV2\\') when running multiple pinned versions simultaneously.",
                        $slug,
                        $prefix,
                        $existing['version'],
                        $version,
                        self::expectedNamespacePrefix($slug)
                    ));
                }
                throw new \RuntimeException(sprintf(
                    "Autoload namespace prefix '%s' is already registered by plugin '%s'.",
                    $prefix,
                    $existing['slug']
                ));
            }

            $this->prefixes[$prefix] = [
                'slug' => $slug,
                'version' => $version,
                'dir' => $realTargetDir,
                'real_plugin_dir' => $resolvedPluginDir,
            ];
        }

        // Match longest / most specific namespace prefixes first
        uksort($this->prefixes, static fn(string $a, string $b): int => strlen($b) <=> strlen($a));

        $this->ensureSplRegistered();
    }

    /**
     * Resolves and requires a class file from a registered plugin PSR-4 root.
     */
    public function loadClass(string $class): bool
    {
        $fqcn = ltrim($class, '\\');
        if (!str_starts_with($fqcn, self::NAMESPACE_ROOT . '\\')) {
            return false;
        }

        foreach ($this->prefixes as $prefix => $entry) {
            if (!str_starts_with($fqcn, $prefix)) {
                continue;
            }

            $relativeClass = substr($fqcn, strlen($prefix));
            if ($relativeClass === '' || str_contains($relativeClass, '..') || str_contains($relativeClass, "\0")) {
                return false;
            }

            $relativePath = str_replace('\\', DIRECTORY_SEPARATOR, $relativeClass) . '.php';
            $candidate = $entry['dir'] . DIRECTORY_SEPARATOR . $relativePath;
            if (is_link($candidate) || !is_file($candidate)) {
                return false;
            }

            $realFile = realpath($candidate);
            if ($realFile === false || !str_starts_with($realFile, $entry['dir'] . DIRECTORY_SEPARATOR)) {
                return false;
            }

            (static function (string $file): void {
                require_once $file;
            })($realFile);

            return true;
        }

        return false;
    }

    /**
     * Removes all namespace registrations belonging to a specific plugin slug.
     */
    public function unregisterPlugin(string $slug): void
    {
        $cleanSlug = strtolower(trim($slug));
        foreach ($this->prefixes as $prefix => $entry) {
            if ($entry['slug'] === $cleanSlug) {
                unset($this->prefixes[$prefix]);
            }
        }
        if ($this->prefixes === []) {
            $this->unregisterSpl();
        }
    }

    /**
     * Clears all registered plugin PSR-4 prefixes and unregisters the SPL handler.
     */
    public function reset(): void
    {
        $this->prefixes = [];
        $this->unregisterSpl();
    }

    /**
     * Returns diagnostic metadata for currently registered plugin PSR-4 prefixes.
     *
     * @return array<string, array{slug: string, version: string, dir: string}>
     */
    public function getRegisteredPrefixes(): array
    {
        $out = [];
        foreach ($this->prefixes as $prefix => $entry) {
            $out[$prefix] = [
                'slug' => $entry['slug'],
                'version' => $entry['version'],
                'dir' => $entry['dir'],
            ];
        }
        return $out;
    }

    private function ensureSplRegistered(): void
    {
        if ($this->splRegistered) {
            return;
        }
        $this->splHandler = fn(string $class): bool => $this->loadClass($class);
        spl_autoload_register($this->splHandler);
        $this->splRegistered = true;
    }

    private function unregisterSpl(): void
    {
        if (!$this->splRegistered || $this->splHandler === null) {
            return;
        }
        spl_autoload_unregister($this->splHandler);
        $this->splHandler = null;
        $this->splRegistered = false;
    }
}
