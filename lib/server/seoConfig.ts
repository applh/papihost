import fs from 'fs';
import os from 'os';
import path from 'path';

export const SEO_ENV_KEYS = [
  'SEO_INDEXING_ENABLED',
  'SEO_BOT_INDEXING',
  'ALLOW_SEARCH_BOTS',
] as const;

export type SeoConfigSource = 'override' | 'env' | 'config.php' | 'default';

export interface ResolvedSeoConfig {
  enabled: boolean;
  source: SeoConfigSource;
  envKey: string | null;
  envValue: string | null;
  overrideActive: boolean;
}

const DATA_DIR = path.join(os.tmpdir(), 'papihost-data');
const OVERRIDE_FILE = path.join(DATA_DIR, 'seo-switch.json');

/**
 * Parses an explicit boolean flag string.
 * Returns `null` if unset or empty; strictly `false` for "0", "false", "no", "off",
 * and `true` only for "1", "true", "yes", "on".
 */
export function parseStrictSwitchValue(raw: string | undefined | null): boolean | null {
  if (typeof raw !== 'string') return null;
  const normalized = raw.trim().toLowerCase();
  if (normalized === '') return null;
  if (normalized === '1' || normalized === 'true' || normalized === 'yes' || normalized === 'on') {
    return true;
  }
  if (normalized === '0' || normalized === 'false' || normalized === 'no' || normalized === 'off') {
    return false;
  }
  // Fail closed on unrecognized values
  return false;
}

/**
 * Extracts literal `'allow_bots'` or `'seo_indexing'` boolean from a PHP config.php without executing PHP.
 */
export function extractSeoFlagFromPhpConfig(phpContent: string): boolean | null {
  const seoBlock = phpContent.match(/'seo'\s*=>\s*\[([\s\S]*?)\]/);
  if (seoBlock) {
    const literalBool = seoBlock[1].match(/'allow_bots'\s*=>\s*(true|false)\b/i);
    if (literalBool) {
      return literalBool[1].toLowerCase() === 'true';
    }
    const fallbackString = seoBlock[1].match(
      /'allow_bots'\s*=>[\s\S]*?(?:return\s+(true|false)\s*;|:\s*['"]([01]|true|false)['"])/i
    );
    if (fallbackString) {
      const token = (fallbackString[1] || fallbackString[2] || '').toLowerCase();
      return token === 'true' || token === '1';
    }
  }

  const flatBool = phpContent.match(/'seo_indexing'\s*=>\s*(true|false|['"][01]['"])/i);
  if (flatBool) {
    const cleaned = flatBool[1].replace(/['"]/g, '').toLowerCase();
    return cleaned === 'true' || cleaned === '1';
  }

  return null;
}

export function readSeoRuntimeOverride(overridePath = OVERRIDE_FILE): boolean | null {
  if (!fs.existsSync(/*turbopackIgnore: true*/ overridePath)) return null;
  try {
    const raw = fs.readFileSync(/*turbopackIgnore: true*/ overridePath, 'utf8');
    const parsed = JSON.parse(raw) as { enabled?: unknown };
    return typeof parsed.enabled === 'boolean' ? parsed.enabled : null;
  } catch {
    return null;
  }
}

export function writeSeoRuntimeOverride(enabled: boolean | null, overridePath = OVERRIDE_FILE): void {
  if (enabled === null) {
    if (fs.existsSync(/*turbopackIgnore: true*/ overridePath)) {
      fs.unlinkSync(/*turbopackIgnore: true*/ overridePath);
    }
    return;
  }
  const dir = path.dirname(overridePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
  fs.writeFileSync(
    overridePath,
    JSON.stringify({ enabled, updatedAt: new Date().toISOString() }, null, 2),
    { mode: 0o600 }
  );
}

/**
 * Resolves whether search engine bots are allowed to reference/index the site.
 *
 * Precedence:
 * 1. Explicit runtime admin switch override (if set via authenticated /console)
 * 2. Environment variable (`SEO_INDEXING_ENABLED`, or alias): if "0" -> deactivated; if "1"/"true" -> activated
 * 3. Optional local `php-src/config/config.php` literal fallback
 * 4. Default: `false` (SEO referencing deactivated when unset or 0)
 */
export function resolveSeoConfig(options?: {
  env?: Record<string, string | undefined>;
  phpConfigContent?: string | null;
  override?: boolean | null;
}): ResolvedSeoConfig {
  const env = options?.env ?? process.env;

  let envKey: string | null = null;
  let envValue: string | null = null;
  let envParsed: boolean | null = null;

  for (const key of SEO_ENV_KEYS) {
    const raw = env[key];
    if (typeof raw === 'string' && raw.trim() !== '') {
      envKey = key;
      envValue = raw.trim();
      envParsed = parseStrictSwitchValue(raw);
      break;
    }
  }

  const runtimeOverride =
    options?.override !== undefined ? options.override : readSeoRuntimeOverride();

  if (runtimeOverride !== null) {
    return {
      enabled: runtimeOverride,
      source: 'override',
      envKey,
      envValue,
      overrideActive: true,
    };
  }

  if (envParsed !== null) {
    return {
      enabled: envParsed,
      source: 'env',
      envKey,
      envValue,
      overrideActive: false,
    };
  }

  let phpFlag: boolean | null = null;
  if (typeof options?.phpConfigContent === 'string') {
    phpFlag = extractSeoFlagFromPhpConfig(options.phpConfigContent);
  } else if (options?.phpConfigContent === undefined) {
    const defaultPhpConfigPath = path.resolve(process.cwd(), 'php-src', 'config', 'config.php');
    if (fs.existsSync(defaultPhpConfigPath)) {
      try {
        phpFlag = extractSeoFlagFromPhpConfig(fs.readFileSync(defaultPhpConfigPath, 'utf8'));
      } catch {
        // Ignore unreadable local php config
      }
    }
  }

  if (phpFlag !== null) {
    return {
      enabled: phpFlag,
      source: 'config.php',
      envKey,
      envValue,
      overrideActive: false,
    };
  }

  return {
    enabled: false,
    source: 'default',
    envKey,
    envValue,
    overrideActive: false,
  };
}

export function isSeoIndexingEnabled(options?: {
  env?: Record<string, string | undefined>;
  phpConfigContent?: string | null;
  override?: boolean | null;
}): boolean {
  return resolveSeoConfig(options).enabled;
}
