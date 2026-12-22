export type ManagedDomainMode = 'single_html' | 'proxy';
export type ProxyPathMode = 'passthrough' | 'root_only';

export interface DomainFormInput {
  host: string;
  mode: ManagedDomainMode;
  enabled: boolean;
  aliasesText: string;
  canonicalRedirect: boolean;
  cachePublic: boolean;
  cacheTtlSec: number;
  seoAllowBots: boolean;
  html: string;
  proxyTargetUrl: string;
  proxyPathMode: ProxyPathMode;
  proxyRewriteRedirects: boolean;
  proxyTimeoutSec: number;
  proxyMaxBytes: number;
  notes: string;
}

export interface DomainValidationResult {
  ok: boolean;
  errors: string[];
  normalizedHost: string;
  normalizedAliases: string[];
  normalizedProxyUrl: string | null;
  htmlByteLength: number;
}

const HOST_REGEX = /^[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?$/;
const IPV4_REGEX = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

export const DEFAULT_MAX_HTML_BYTES = 2 * 1024 * 1024; // 2 MB
export const MAX_ALIASES = 20;

export function normalizeHostname(raw: string): string {
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) return '';
  const withoutScheme = trimmed.replace(/^https?:\/\//, '').split('/')[0] ?? '';
  const hostOnly = withoutScheme.split(':')[0] ?? '';
  return hostOnly.replace(/\.+$/, '');
}

export function isValidFqdn(host: string): boolean {
  if (!host || host.length > 253 || host.includes('..') || !host.includes('.')) {
    return false;
  }
  if (!HOST_REGEX.test(host)) {
    return false;
  }
  const labels = host.split('.');
  return labels.every(
    (label) => label.length >= 1 && label.length <= 63 && !label.startsWith('-') && !label.endsWith('-')
  );
}

export function isRestrictedIpLiteral(host: string): boolean {
  const unbracketed = host.replace(/^\[|\]$/g, '').toLowerCase();
  if (!unbracketed) return true;

  if (unbracketed === '::1' || unbracketed === '::' || unbracketed.startsWith('fc') || unbracketed.startsWith('fd') || unbracketed.startsWith('fe80:') || unbracketed.startsWith('::ffff:')) {
    return true;
  }

  const ipv4Match = IPV4_REGEX.exec(unbracketed);
  if (!ipv4Match) return false;

  const octets = ipv4Match.slice(1).map((n) => Number(n));
  if (octets.some((o) => Number.isNaN(o) || o < 0 || o > 255)) {
    return true;
  }

  const [a, b] = octets;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a >= 224) return true;

  return false;
}

export function parseAliasesInput(rawAliases: string, primaryHost: string): {
  aliases: string[];
  invalid: string[];
} {
  const tokens = rawAliases
    .split(/[\s,;]+/)
    .map((item) => normalizeHostname(item))
    .filter(Boolean);

  const aliases: string[] = [];
  const invalid: string[] = [];
  const seen = new Set<string>();

  for (const token of tokens) {
    if (token === primaryHost) continue;
    if (!isValidFqdn(token)) {
      invalid.push(token);
      continue;
    }
    if (!seen.has(token)) {
      seen.add(token);
      aliases.push(token);
    }
  }

  return { aliases, invalid };
}

export function validateProxyTargetUrl(
  rawUrl: string,
  blockedHosts: string[] = []
): { ok: true; normalizedUrl: string } | { ok: false; error: string } {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return { ok: false, error: 'Upstream proxy URL is required.' };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: 'Upstream proxy URL must be a valid http:// or https:// URL.' };
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return { ok: false, error: 'Upstream proxy URL must start with https:// or http://.' };
  }

  if (parsed.username || parsed.password) {
    return { ok: false, error: 'Upstream proxy URL must not contain embedded credentials.' };
  }

  const hostname = parsed.hostname.toLowerCase();
  if (
    !hostname ||
    hostname === 'localhost' ||
    hostname.endsWith('.localhost') ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal') ||
    isRestrictedIpLiteral(hostname)
  ) {
    return {
      ok: false,
      error: 'Upstream proxy target cannot point to localhost, private LAN, or metadata IP ranges.',
    };
  }

  const port = parsed.port ? Number(parsed.port) : parsed.protocol === 'https:' ? 443 : 80;
  if (port !== 80 && port !== 443) {
    return {
      ok: false,
      error: 'Only standard HTTP (80) and HTTPS (443) ports are allowed for proxied origins.',
    };
  }

  const blockedSet = new Set(blockedHosts.map((h) => h.trim().toLowerCase()).filter(Boolean));
  if (blockedSet.has(hostname)) {
    return {
      ok: false,
      error: `Proxy target "${hostname}" cannot point back to a hostname managed by this domain.`,
    };
  }

  const normalizedPath = parsed.pathname === '/' ? '' : parsed.pathname.replace(/\/+$/, '');
  const normalizedUrl = `${parsed.protocol}//${hostname}${normalizedPath}${parsed.search}`;
  return { ok: true, normalizedUrl };
}

export function utf8ByteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}

export function validateDomainForm(
  input: DomainFormInput,
  options?: { maxHtmlBytes?: number; requireHtml?: boolean }
): DomainValidationResult {
  const maxHtmlBytes = options?.maxHtmlBytes ?? DEFAULT_MAX_HTML_BYTES;
  const requireHtml = options?.requireHtml ?? false;
  const errors: string[] = [];

  const normalizedHost = normalizeHostname(input.host);
  if (!isValidFqdn(normalizedHost)) {
    errors.push('Enter a valid fully-qualified domain name (e.g. launch.example.com).');
  }

  const { aliases: normalizedAliases, invalid: invalidAliases } = parseAliasesInput(
    input.aliasesText,
    normalizedHost
  );
  if (invalidAliases.length > 0) {
    errors.push(`Invalid alias hostname(s): ${invalidAliases.join(', ')}.`);
  }
  if (normalizedAliases.length > MAX_ALIASES) {
    errors.push(`A domain can have at most ${MAX_ALIASES} aliases.`);
  }

  const htmlByteLength = utf8ByteLength(input.html);
  let normalizedProxyUrl: string | null = null;

  if (input.mode === 'single_html') {
    if (requireHtml && htmlByteLength === 0) {
      errors.push('Provide HTML content or upload an .html file for Single HTML mode.');
    }
    if (htmlByteLength > maxHtmlBytes) {
      errors.push(`HTML content exceeds the ${Math.round(maxHtmlBytes / 1024)} KB limit.`);
    }
    if (input.html.includes('\0')) {
      errors.push('HTML content cannot contain null bytes.');
    }
  } else {
    const proxyCheck = validateProxyTargetUrl(input.proxyTargetUrl, [
      normalizedHost,
      ...normalizedAliases,
    ]);
    if (!proxyCheck.ok) {
      errors.push(proxyCheck.error);
    } else {
      normalizedProxyUrl = proxyCheck.normalizedUrl;
    }

    if (input.proxyTimeoutSec < 1 || input.proxyTimeoutSec > 25) {
      errors.push('Proxy timeout must be between 1 and 25 seconds.');
    }
  }

  if (input.cacheTtlSec < 0 || input.cacheTtlSec > 86400 * 30) {
    errors.push('Cache TTL must be between 0 and 2,592,000 seconds.');
  }

  return {
    ok: errors.length === 0,
    errors,
    normalizedHost,
    normalizedAliases,
    normalizedProxyUrl,
    htmlByteLength,
  };
}

export function filterDomainsList<
  T extends { host: string; aliases: string[]; mode: ManagedDomainMode; proxy_target_url?: string | null; notes?: string }
>(domains: T[], search: string, modeFilter: 'all' | ManagedDomainMode): T[] {
  const q = search.trim().toLowerCase();
  return domains.filter((d) => {
    if (modeFilter !== 'all' && d.mode !== modeFilter) {
      return false;
    }
    if (!q) return true;
    return (
      d.host.toLowerCase().includes(q) ||
      d.aliases.some((a) => a.toLowerCase().includes(q)) ||
      (d.proxy_target_url ?? '').toLowerCase().includes(q) ||
      (d.notes ?? '').toLowerCase().includes(q)
    );
  });
}
