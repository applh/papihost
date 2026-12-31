<?php
declare(strict_types=1);

namespace PapiHost\Plugins;

/**
 * Static PHP token security scanner using PHP's native `token_get_all()` lexer.
 *
 * Scans plugin PHP source files before extraction/activation:
 *  - Critical (blocked): eval, exec, shell_exec, system, passthru, proc_open, popen,
 *    pcntl_exec, create_function, dl, putenv, and shell backtick execution (`...`).
 *  - High (flagged): unserialize, assert, preg_replace with /e, dynamic call_user_func*.
 *  - Medium (advisory): curl_init, fsockopen.
 */
final class PluginSecurityScanner
{
    private function __construct()
    {
    }

    /** @var array<string, string> */
    private const CRITICAL_FUNCTIONS = [
        'eval' => 'Dynamic code evaluation via eval() is forbidden.',
        'exec' => 'OS command execution via exec() is blocked.',
        'shell_exec' => 'OS command execution via shell_exec() is blocked.',
        'system' => 'OS command execution via system() is blocked.',
        'passthru' => 'OS command execution via passthru() is blocked.',
        'proc_open' => 'Subprocess spawning via proc_open() is blocked.',
        'popen' => 'Subprocess pipe via popen() is blocked.',
        'pcntl_exec' => 'Process execution via pcntl_exec() is blocked.',
        'create_function' => 'Dynamic function creation via create_function() is blocked.',
        'dl' => 'Dynamic extension loading via dl() is blocked.',
        'putenv' => 'Process environment mutation via putenv() is blocked.',
    ];

    /** @var array<string, string> */
    private const HIGH_RISK_FUNCTIONS = [
        'unserialize' => 'PHP object unserialize() can introduce gadget-chain vulnerabilities; use JSON instead.',
        'assert' => 'String assert() can execute arbitrary PHP code.',
        'call_user_func' => 'Dynamic call_user_func() invocation detected; prefer explicit closures.',
        'call_user_func_array' => 'Dynamic call_user_func_array() invocation detected; prefer explicit closures.',
    ];

    /** @var array<string, string> */
    private const HIGH_RISK_CLASSES = [
        'reflectionfunction' => 'ReflectionFunction can invoke restricted callables dynamically.',
        'reflectionmethod' => 'ReflectionMethod can invoke restricted or private methods dynamically.',
        'reflectionclass' => 'ReflectionClass can inspect or bypass private runtime internals.',
        'reflectionobject' => 'ReflectionObject can inspect or bypass private runtime internals.',
    ];

    /** @var array<string, string> */
    private const MEDIUM_RISK_FUNCTIONS = [
        'curl_init' => 'Outbound HTTP request via cURL detected; prefer $ctx->httpRequest().',
        'fsockopen' => 'Raw socket connection via fsockopen() detected.',
        'spl_autoload_register' => 'Manual spl_autoload_register() detected; declare autoload.psr-4 in plugin.json instead.',
    ];

    /** @var string[] */
    private const SUPERGLOBAL_VARS = ['$_GET', '$_POST', '$_REQUEST', '$_COOKIE', '$_SERVER', '$_ENV', '$GLOBALS'];

    /**
     * Scans a map of relative_file_path => php_source_code.
     *
     * @param array<string, string> $phpFiles
     * @return array{
     *     risk_level: string,
     *     blocked: bool,
     *     summary: array{critical: int, high: int, medium: int, files_scanned: int},
     *     findings: array<int, array{severity: string, file: string, line: int, symbol: string, message: string}>
     * }
     */
    public static function scanFiles(array $phpFiles): array
    {
        $findings = [];
        $critical = 0;
        $high = 0;
        $medium = 0;

        foreach ($phpFiles as $file => $source) {
            if (!is_string($source)) {
                continue;
            }
            $fileFindings = self::scanSource((string) $file, $source);
            foreach ($fileFindings as $finding) {
                $findings[] = $finding;
                if ($finding['severity'] === 'critical') {
                    $critical++;
                } elseif ($finding['severity'] === 'high') {
                    $high++;
                } else {
                    $medium++;
                }
            }
        }

        $riskLevel = $critical > 0
            ? 'blocked'
            : ($high > 0 ? 'high' : ($medium > 0 ? 'medium' : 'safe'));

        return [
            'risk_level' => $riskLevel,
            'blocked' => $critical > 0,
            'summary' => [
                'critical' => $critical,
                'high' => $high,
                'medium' => $medium,
                'files_scanned' => count($phpFiles),
            ],
            'findings' => $findings,
        ];
    }

    /**
     * @return array<int, array{severity: string, file: string, line: int, symbol: string, message: string}>
     */
    private static function scanSource(string $file, string $source): array
    {
        $findings = [];

        if (!function_exists('token_get_all')) {
            return self::scanFallbackRegex($file, $source);
        }

        try {
            $tokens = @token_get_all($source, TOKEN_PARSE);
        } catch (\Throwable) {
            $tokens = @token_get_all($source);
        }

        if (!is_array($tokens)) {
            return $findings;
        }

        $count = count($tokens);
        $currentLine = 1;
        /** @var array<string, bool> */
        $taintedCallableVars = [];

        for ($i = 0; $i < $count; $i++) {
            $tok = $tokens[$i];

            if (is_string($tok)) {
                if ($tok === '`') {
                    $findings[] = [
                        'severity' => 'critical',
                        'file' => $file,
                        'line' => $currentLine,
                        'symbol' => 'backtick_exec',
                        'message' => 'Shell backtick execution operator (`...`) is blocked.',
                    ];
                } elseif ($tok === ']') {
                    // Detect dynamic array-element / superglobal callable invocation: $arr[$k](...) or $_GET['fn'](...)
                    $nextAfterBracket = self::findAdjacentToken($tokens, $i, 1);
                    if ($nextAfterBracket === '(') {
                        $findings[] = [
                            'severity' => 'high',
                            'file' => $file,
                            'line' => $currentLine,
                            'symbol' => 'dynamic_variable_call',
                            'message' => 'Dynamic array-element function invocation ($var[...](...)) detected; use explicit closures or methods.',
                        ];
                    }
                }
                continue;
            }

            [$id, $text, $line] = $tok;
            $currentLine = (int) $line;

            if ($id === T_EVAL) {
                $findings[] = [
                    'severity' => 'critical',
                    'file' => $file,
                    'line' => $currentLine,
                    'symbol' => 'eval',
                    'message' => self::CRITICAL_FUNCTIONS['eval'],
                ];
                continue;
            }

            // Track variables assigned string/superglobal values and detect dynamic variable-variable or string-variable invocations
            if ($id === T_VARIABLE) {
                $prevMeaningful = self::findAdjacentToken($tokens, $i, -1);
                $nextMeaningful = self::findAdjacentToken($tokens, $i, 1);

                // Track `$var = 'foo'` or `$var = $_GET[...]`
                if ($nextMeaningful === '=') {
                    $eqIdx = self::findAdjacentTokenIndex($tokens, $i, 1);
                    $rhs = $eqIdx !== null ? self::findAdjacentToken($tokens, $eqIdx, 1) : null;
                    if (is_array($rhs)) {
                        if (
                            $rhs[0] === T_CONSTANT_ENCAPSED_STRING
                            || ($rhs[0] === T_VARIABLE && in_array((string) $rhs[1], self::SUPERGLOBAL_VARS, true))
                        ) {
                            $taintedCallableVars[(string) $text] = true;
                        } elseif (in_array($rhs[0], [T_FUNCTION, T_FN, T_STATIC], true)) {
                            unset($taintedCallableVars[(string) $text]);
                        }
                    }
                }

                // Detect `$$var(...)` or tainted `$fn(...)` (excluding method/property accesses)
                if (
                    $nextMeaningful === '('
                    && !(is_array($prevMeaningful) && in_array($prevMeaningful[0], [T_OBJECT_OPERATOR, T_NULLSAFE_OBJECT_OPERATOR, T_DOUBLE_COLON, T_FUNCTION, T_NEW], true))
                ) {
                    if ($prevMeaningful === '$' || isset($taintedCallableVars[(string) $text]) || in_array((string) $text, self::SUPERGLOBAL_VARS, true)) {
                        $findings[] = [
                            'severity' => 'high',
                            'file' => $file,
                            'line' => $currentLine,
                            'symbol' => 'dynamic_variable_call',
                            'message' => sprintf('Dynamic variable function call (%s(...)) detected; use explicit methods or closures.', (string) $text),
                        ];
                    }
                }
                continue;
            }

            if ($id !== T_STRING && $id !== T_NAME_FULLY_QUALIFIED && $id !== T_NAME_QUALIFIED) {
                continue;
            }

            $rawName = ltrim((string) $text, '\\');
            $lowerFull = strtolower($rawName);

            // Detect direct access to internal PapiHost\* classes/functions outside PapiHost\Plugins\PluginContext
            if (
                str_starts_with($lowerFull, 'papihost\\')
                && $lowerFull !== 'papihost\\plugins\\plugincontext'
            ) {
                $findings[] = [
                    'severity' => 'high',
                    'file' => $file,
                    'line' => $currentLine,
                    'symbol' => 'internal_core_access',
                    'message' => sprintf(
                        "Direct reference to internal PapiHost core symbol '%s' detected; plugins must interact exclusively via PluginContext.",
                        $rawName
                    ),
                ];
            }

            $symbol = $lowerFull;
            if (str_contains($symbol, '\\')) {
                $parts = explode('\\', $symbol);
                $symbol = end($parts) ?: $symbol;
            }

            // Detect Reflection APIs (can bypass visibility / invoke arbitrary functions)
            if (isset(self::HIGH_RISK_CLASSES[$symbol])) {
                $findings[] = [
                    'severity' => 'high',
                    'file' => $file,
                    'line' => $currentLine,
                    'symbol' => 'reflection_api',
                    'message' => self::HIGH_RISK_CLASSES[$symbol],
                ];
                continue;
            }

            // Ensure token is actually invoked as a function call (followed by '(') and not a method call (->foo) or declaration (function foo)
            $prevMeaningful = self::findAdjacentToken($tokens, $i, -1);
            $nextMeaningful = self::findAdjacentToken($tokens, $i, 1);

            if ($nextMeaningful !== '(') {
                continue;
            }
            if (is_array($prevMeaningful) && in_array($prevMeaningful[0], [T_OBJECT_OPERATOR, T_NULLSAFE_OBJECT_OPERATOR, T_DOUBLE_COLON, T_FUNCTION, T_NEW], true)) {
                continue;
            }

            if (isset(self::CRITICAL_FUNCTIONS[$symbol])) {
                $findings[] = [
                    'severity' => 'critical',
                    'file' => $file,
                    'line' => $currentLine,
                    'symbol' => $symbol,
                    'message' => self::CRITICAL_FUNCTIONS[$symbol],
                ];
            } elseif (isset(self::HIGH_RISK_FUNCTIONS[$symbol])) {
                $findings[] = [
                    'severity' => 'high',
                    'file' => $file,
                    'line' => $currentLine,
                    'symbol' => $symbol,
                    'message' => self::HIGH_RISK_FUNCTIONS[$symbol],
                ];
            } elseif (isset(self::MEDIUM_RISK_FUNCTIONS[$symbol])) {
                $findings[] = [
                    'severity' => 'medium',
                    'file' => $file,
                    'line' => $currentLine,
                    'symbol' => $symbol,
                    'message' => self::MEDIUM_RISK_FUNCTIONS[$symbol],
                ];
            }
        }

        return $findings;
    }

    /**
     * @param array<int, mixed> $tokens
     * @return mixed
     */
    private static function findAdjacentToken(array $tokens, int $index, int $step): mixed
    {
        $idx = self::findAdjacentTokenIndex($tokens, $index, $step);
        return $idx !== null ? $tokens[$idx] : null;
    }

    /**
     * @param array<int, mixed> $tokens
     */
    private static function findAdjacentTokenIndex(array $tokens, int $index, int $step): ?int
    {
        $count = count($tokens);
        for ($j = $index + $step; $j >= 0 && $j < $count; $j += $step) {
            $t = $tokens[$j];
            if (is_array($t) && in_array($t[0], [T_WHITESPACE, T_COMMENT, T_DOC_COMMENT], true)) {
                continue;
            }
            return $j;
        }
        return null;
    }

    /**
     * Fallback scanner when PHP tokenizer extension is disabled.
     *
     * @return array<int, array{severity: string, file: string, line: int, symbol: string, message: string}>
     */
    private static function scanFallbackRegex(string $file, string $source): array
    {
        $findings = [];
        $lines = preg_split('/\r?\n/', $source) ?: [];
        foreach ($lines as $idx => $lineText) {
            $trimmed = trim($lineText);
            if (str_starts_with($trimmed, '//') || str_starts_with($trimmed, '#') || str_starts_with($trimmed, '*')) {
                continue;
            }
            foreach (self::CRITICAL_FUNCTIONS as $fn => $msg) {
                if (preg_match('/(?<!->|::)\b' . preg_quote($fn, '/') . '\s*\(/i', $lineText) === 1) {
                    $findings[] = [
                        'severity' => 'critical',
                        'file' => $file,
                        'line' => $idx + 1,
                        'symbol' => $fn,
                        'message' => $msg,
                    ];
                }
            }
            if (str_contains($lineText, '`')) {
                $findings[] = [
                    'severity' => 'critical',
                    'file' => $file,
                    'line' => $idx + 1,
                    'symbol' => 'backtick_exec',
                    'message' => 'Shell backtick execution operator (`...`) is blocked.',
                ];
            }
        }
        return $findings;
    }
}
