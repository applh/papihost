/**
 * Pure TypeScript helpers for the PapiHost Plugin Registry v1.0,
 * SemVer update comparison, Ed25519 key/signature wire-format validation,
 * and per-domain plugin activation/settings scoping.
 *
 * Zero Node-only or browser-only dependencies so it runs identically in
 * Next.js client components, API routes, and node:test unit tests.
 */

export const PLUGIN_REGISTRY_SCHEMA = 'papihost.plugin_registry/v1';

export interface PluginRegistryEntry {
  slug: string;
  name: string;
  version: string;
  description: string;
  author: string;
  category?: string;
  license?: string;
  min_php?: string;
  download_url: string;
  sha256: string;
  signature?: string;
  signature_key_id?: string;
  homepage?: string;
  capabilities?: string[];
  hooks?: string[];
  mcp_tools?: string[];
  highlights?: string[];
  test_scenario?: string;
  released_at?: string;
}

export interface PluginRegistryFeed {
  schema: typeof PLUGIN_REGISTRY_SCHEMA;
  name: string;
  description?: string;
  generated_at: string;
  plugins: PluginRegistryEntry[];
}

export interface RegistryValidationResult {
  ok: boolean;
  errors: string[];
  warnings: string[];
  plugins: PluginRegistryEntry[];
}

const SLUG_REGEX = /^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$/;
const SEMVER_REGEX =
  /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+([0-9A-Za-z.-]+))?$/;
const SHA256_REGEX = /^[a-f0-9]{64}$/i;
const KEY_ID_REGEX = /^[A-Za-z0-9._-]{1,64}$/;

export function compareSemver(a: string, b: string): number {
  const safeA = typeof a === 'string' ? a.trim() : '';
  const safeB = typeof b === 'string' ? b.trim() : '';
  const ma = SEMVER_REGEX.exec(safeA);
  const mb = SEMVER_REGEX.exec(safeB);
  if (!ma || !mb) {
    return safeA.localeCompare(safeB);
  }
  for (let i = 1; i <= 3; i++) {
    const diff = Number(ma[i]) - Number(mb[i]);
    if (diff !== 0) return diff > 0 ? 1 : -1;
  }
  const preA = ma[4] || '';
  const preB = mb[4] || '';
  if (!preA && !preB) return 0;
  if (!preA && preB) return 1; // stable > prerelease
  if (preA && !preB) return -1;
  return preA.localeCompare(preB);
}

export function isUpdateAvailable(installedVersion: string, latestVersion: string): boolean {
  if (typeof installedVersion !== 'string' || typeof latestVersion !== 'string') return false;
  if (!installedVersion.trim() || !latestVersion.trim()) return false;
  return compareSemver(latestVersion, installedVersion) > 0;
}

export interface Ed25519FormatCheck {
  ok: boolean;
  encoding?: 'hex' | 'base64' | 'base64url';
  byteLength?: number;
  error?: string;
}

/**
 * Validates raw Ed25519 public key (32 bytes) or detached signature (64 bytes)
 * encoded in hex, standard base64, or base64url — matching PHP PluginSignatureVerifier.
 */
export function validateEd25519KeyOrSignatureFormat(
  raw: string,
  expectedBytes: 32 | 64
): Ed25519FormatCheck {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: false, error: 'Value is empty.' };
  }

  // Hex check
  if (trimmed.length === expectedBytes * 2 && /^[a-fA-F0-9]+$/.test(trimmed)) {
    return { ok: true, encoding: 'hex', byteLength: expectedBytes };
  }

  // Base64 / Base64url check
  const isBase64Url = /[-_]/.test(trimmed);
  if (!/^[A-Za-z0-9+/=_-]+$/.test(trimmed)) {
    return {
      ok: false,
      error: `Invalid characters. Expected ${expectedBytes}-byte hex (${expectedBytes * 2} chars) or base64/base64url.`,
    };
  }

  const normalized = trimmed.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);

  // Pure byte length calculation without requiring Node Buffer or atob
  const paddingChars = padded.endsWith('==') ? 2 : padded.endsWith('=') ? 1 : 0;
  const byteLength = Math.floor((padded.length * 3) / 4) - paddingChars;

  if (byteLength !== expectedBytes) {
    return {
      ok: false,
      byteLength,
      error: `Expected ${expectedBytes} bytes, decoded ${byteLength} bytes.`,
    };
  }

  return {
    ok: true,
    encoding: isBase64Url ? 'base64url' : 'base64',
    byteLength,
  };
}

export function validatePluginRegistry(input: unknown): RegistryValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const plugins: PluginRegistryEntry[] = [];

  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, errors: ['Registry payload must be a JSON object.'], warnings, plugins };
  }

  const obj = input as Record<string, unknown>;
  if (obj.schema !== PLUGIN_REGISTRY_SCHEMA) {
    errors.push(`schema must be "${PLUGIN_REGISTRY_SCHEMA}".`);
  }
  if (typeof obj.name !== 'string' || !obj.name.trim()) {
    errors.push('name is required.');
  }
  if (!Array.isArray(obj.plugins)) {
    errors.push('plugins must be an array.');
    return { ok: false, errors, warnings, plugins };
  }

  const seenSlugs = new Set<string>();
  obj.plugins.forEach((rawItem, idx) => {
    const label = `plugins[${idx}]`;
    if (!rawItem || typeof rawItem !== 'object' || Array.isArray(rawItem)) {
      errors.push(`${label} must be an object.`);
      return;
    }
    const item = rawItem as Record<string, unknown>;
    const slug = typeof item.slug === 'string' ? item.slug.trim().toLowerCase() : '';
    const name = typeof item.name === 'string' ? item.name.trim() : '';
    const version = typeof item.version === 'string' ? item.version.trim() : '';
    const description = typeof item.description === 'string' ? item.description.trim() : '';
    const author = typeof item.author === 'string' ? item.author.trim() : 'Community';
    const downloadUrl = typeof item.download_url === 'string' ? item.download_url.trim() : '';
    const sha256 = typeof item.sha256 === 'string' ? item.sha256.trim().toLowerCase() : '';

    if (!SLUG_REGEX.test(slug)) {
      errors.push(`${label}.slug "${slug}" is invalid.`);
    } else if (seenSlugs.has(slug)) {
      errors.push(`${label}.slug "${slug}" is duplicated in the registry.`);
    } else {
      seenSlugs.add(slug);
    }

    if (!name) errors.push(`${label}.name is required.`);
    if (!SEMVER_REGEX.test(version)) {
      errors.push(`${label}.version "${version}" must be valid SemVer (e.g. 1.0.0).`);
    }
    if (!downloadUrl) {
      errors.push(`${label}.download_url is required.`);
    } else if (!downloadUrl.startsWith('https://') && !downloadUrl.startsWith('/api/plugins/')) {
      errors.push(`${label}.download_url must use https:// (or relative /api/plugins/ path).`);
    }
    if (sha256 && !SHA256_REGEX.test(sha256)) {
      errors.push(`${label}.sha256 must be a 64-character hex digest.`);
    } else if (!sha256) {
      warnings.push(`${label} (${slug || idx}) omits sha256 digest pinning.`);
    }

    const signature = typeof item.signature === 'string' ? item.signature.trim() : '';
    const signatureKeyId =
      typeof item.signature_key_id === 'string' ? item.signature_key_id.trim() : '';
    if (signature) {
      const sigCheck = validateEd25519KeyOrSignatureFormat(signature, 64);
      if (!sigCheck.ok) {
        errors.push(`${label}.signature is invalid: ${sigCheck.error}`);
      }
    }
    if (signatureKeyId && !KEY_ID_REGEX.test(signatureKeyId)) {
      errors.push(`${label}.signature_key_id contains invalid characters.`);
    }

    plugins.push({
      slug,
      name,
      version,
      description,
      author,
      category: typeof item.category === 'string' ? item.category.trim() : undefined,
      license: typeof item.license === 'string' ? item.license.trim() : undefined,
      min_php: typeof item.min_php === 'string' ? item.min_php.trim() : undefined,
      download_url: downloadUrl,
      sha256,
      signature: signature || undefined,
      signature_key_id: signatureKeyId || undefined,
      homepage: typeof item.homepage === 'string' ? item.homepage.trim() : undefined,
      capabilities: Array.isArray(item.capabilities)
        ? item.capabilities.filter((v): v is string => typeof v === 'string')
        : undefined,
      hooks: Array.isArray(item.hooks)
        ? item.hooks.filter((v): v is string => typeof v === 'string')
        : undefined,
      mcp_tools: Array.isArray(item.mcp_tools)
        ? item.mcp_tools.filter((v): v is string => typeof v === 'string')
        : undefined,
      highlights: Array.isArray(item.highlights)
        ? item.highlights.filter((v): v is string => typeof v === 'string')
        : undefined,
      test_scenario: typeof item.test_scenario === 'string' ? item.test_scenario.trim() : undefined,
      released_at: typeof item.released_at === 'string' ? item.released_at.trim() : undefined,
    });
  });

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    plugins,
  };
}

export interface DomainScopeConfig {
  enabled: boolean;
  domainScopeMode: 'all' | 'allowlist';
  scopedDomains: string[];
  globalSettings: Record<string, unknown>;
  domainOverrides: Record<
    string,
    {
      enabled?: boolean | null;
      settings?: Record<string, unknown>;
    }
  >;
}

export interface DomainActivationResolution {
  active: boolean;
  domain: string | null;
  reason: 'globally_disabled' | 'override_disabled' | 'override_enabled' | 'allowlist_miss' | 'allowlist_match' | 'all_domains';
  effectiveSettings: Record<string, unknown>;
}

export function normalizeDomainHost(raw: string): string {
  const cleaned = raw.trim().toLowerCase().replace(/^https?:\/\//, '').split('/')[0].split(':')[0];
  return cleaned.replace(/\.+$/, '');
}

/**
 * Pure TypeScript mirror of PHP PluginRuntime::resolveContextForRequest()
 * so the Control Plane UI can preview exact per-domain activation & merged settings.
 */
export function resolveDomainPluginActivation(
  config: DomainScopeConfig,
  rawDomain: string | null | undefined
): DomainActivationResolution {
  const domain = rawDomain ? normalizeDomainHost(rawDomain) : null;
  if (!config.enabled) {
    return {
      active: false,
      domain,
      reason: 'globally_disabled',
      effectiveSettings: { ...config.globalSettings },
    };
  }

  const override = domain ? config.domainOverrides[domain] : undefined;
  const mergedSettings: Record<string, unknown> = {
    ...config.globalSettings,
    ...(override?.settings || {}),
  };

  if (override && override.enabled === false) {
    return {
      active: false,
      domain,
      reason: 'override_disabled',
      effectiveSettings: mergedSettings,
    };
  }

  if (override && override.enabled === true) {
    return {
      active: true,
      domain,
      reason: 'override_enabled',
      effectiveSettings: mergedSettings,
    };
  }

  if (config.domainScopeMode === 'allowlist') {
    const normalizedAllowed = new Set(config.scopedDomains.map(normalizeDomainHost).filter(Boolean));
    if (!domain || !normalizedAllowed.has(domain)) {
      return {
        active: false,
        domain,
        reason: 'allowlist_miss',
        effectiveSettings: mergedSettings,
      };
    }
    return {
      active: true,
      domain,
      reason: 'allowlist_match',
      effectiveSettings: mergedSettings,
    };
  }

  return {
    active: true,
    domain,
    reason: 'all_domains',
    effectiveSettings: mergedSettings,
  };
}
