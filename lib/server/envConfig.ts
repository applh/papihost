import crypto from 'crypto';
import { z } from 'zod';

const CompactHostSchema = z.object({
  id: z.string().min(1).max(64).optional(),
  name: z.string().min(1).max(120).optional(),
  url: z.string().url(),
  key: z.string().min(4).max(256),
  secret: z.string().min(8).max(512),
  env: z.enum(['production', 'staging', 'development']).optional().default('production'),
  provider: z.string().max(80).optional(),
  ro: z.boolean().optional().default(false),
});

const CompactConfigSchema = z.object({
  admin: z.string().min(1).max(256).optional(),
  mcp: z.string().min(1).max(512).optional(),
  key: z.string().min(16).max(512).optional(),
  host: CompactHostSchema.optional(),
  hosts: z.array(CompactHostSchema).max(25).optional(),
});

export type CompactEnvHostInput = z.input<typeof CompactHostSchema>;
export type CompactEnvConfig = z.input<typeof CompactConfigSchema>;

export interface ResolvedEnvHost {
  id: string;
  name: string;
  endpointUrl: string;
  environment: 'production' | 'staging' | 'development';
  provider: string;
  apiKey: string;
  hmacSecret: string;
  readOnly: boolean;
}

export interface CompactConfigDiagnostic {
  status: 'not_set' | 'valid' | 'invalid';
  format?: 'phcfg' | 'json' | 'base64';
  error?: string;
}

export interface ResolvedPapiHostEnv {
  adminPasscode: string;
  mcpToken: string;
  encryptionSeed: string;
  hosts: ResolvedEnvHost[];
  compactConfigActive: boolean;
  compactDiagnostic: CompactConfigDiagnostic;
}

function buildDeterministicHostId(url: string, explicitId?: string, index = 0): string {
  if (explicitId) {
    const cleaned = explicitId
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '-')
      .replace(/^-+|-+$/g, '');
    if (cleaned.length > 0) {
      return cleaned.startsWith('env-') ? cleaned : `env-${cleaned}`;
    }
  }

  try {
    const parsed = new URL(url);
    const hostSlug = parsed.hostname
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '');
    if (hostSlug.length > 0) {
      return index === 0 ? `env-${hostSlug}` : `env-${hostSlug}-${index + 1}`;
    }
  } catch {
    // Fallback to hash below
  }

  const shortHash = crypto.createHash('sha256').update(url).digest('hex').slice(0, 8);
  return `env-host-${shortHash}`;
}

function defaultHostNameFromUrl(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return 'Shared Host';
  }
}

function normalizeHostAliases(rawHost: unknown): unknown {
  if (!rawHost || typeof rawHost !== 'object' || Array.isArray(rawHost)) {
    return rawHost;
  }
  const h = rawHost as Record<string, unknown>;
  return {
    id: h.id,
    name: h.name,
    url: h.url ?? h.endpointUrl ?? h.endpoint,
    key: h.key ?? h.api_key ?? h.apiKey,
    secret: h.secret ?? h.hmac_secret ?? h.hmacSecret,
    env: h.env ?? h.environment,
    provider: h.provider,
    ro: h.ro ?? h.read_only ?? h.readOnly,
  };
}

function normalizeCompactAliases(rawObj: unknown): unknown {
  if (!rawObj || typeof rawObj !== 'object' || Array.isArray(rawObj)) {
    return rawObj;
  }
  const obj = rawObj as Record<string, unknown>;
  return {
    admin: obj.admin ?? obj.adminPasscode ?? obj.admin_passcode,
    mcp: obj.mcp ?? obj.mcpToken ?? obj.mcp_token,
    key: obj.key ?? obj.encryptionKey ?? obj.encryption_key,
    host: obj.host !== undefined ? normalizeHostAliases(obj.host) : undefined,
    hosts: Array.isArray(obj.hosts) ? obj.hosts.map(normalizeHostAliases) : obj.hosts,
  };
}

export function encodeCompactEnvConfig(config: CompactEnvConfig): string {
  const json = JSON.stringify(config);
  const b64url = Buffer.from(json, 'utf8').toString('base64url');
  return `phcfg_${b64url}`;
}

export function inspectCompactEnvConfig(raw: string | undefined): {
  data: z.infer<typeof CompactConfigSchema> | null;
  diagnostic: CompactConfigDiagnostic;
} {
  let trimmed = (raw || '').trim();
  if (!trimmed) {
    return { data: null, diagnostic: { status: 'not_set' } };
  }

  // Strip accidental surrounding quotes from pasted secrets
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"') && !trimmed.startsWith('{"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    trimmed = trimmed.slice(1, -1).trim();
  }

  let jsonText = '';
  let format: 'phcfg' | 'json' | 'base64' = 'json';

  if (trimmed.startsWith('{')) {
    format = 'json';
    jsonText = trimmed;
  } else {
    const isPrefixed = trimmed.startsWith('phcfg_');
    format = isPrefixed ? 'phcfg' : 'base64';
    const payload = (isPrefixed ? trimmed.slice('phcfg_'.length) : trimmed).replace(/\s+/g, '');
    try {
      const decoded = Buffer.from(payload, 'base64url').toString('utf8').trim();
      if (decoded.startsWith('{')) {
        jsonText = decoded;
      } else {
        const standardDecoded = Buffer.from(payload, 'base64').toString('utf8').trim();
        if (standardDecoded.startsWith('{')) {
          jsonText = standardDecoded;
        }
      }
    } catch {
      return {
        data: null,
        diagnostic: {
          status: 'invalid',
          format,
          error: 'Could not decode base64/phcfg_ payload into JSON.',
        },
      };
    }
  }

  if (!jsonText) {
    return {
      data: null,
      diagnostic: {
        status: 'invalid',
        format,
        error: 'Value must be a phcfg_<base64url> token or a JSON object starting with {.',
      },
    };
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(jsonText);
  } catch {
    return {
      data: null,
      diagnostic: {
        status: 'invalid',
        format,
        error: 'Decoded PAPIHOST_CONFIG payload is not valid JSON.',
      },
    };
  }

  const normalized = normalizeCompactAliases(parsedJson);
  const result = CompactConfigSchema.safeParse(normalized);
  if (!result.success) {
    const firstIssue = result.error.issues[0];
    const fieldPath = firstIssue?.path?.length ? firstIssue.path.join('.') : 'root';
    const reason = firstIssue?.message || 'Schema validation failed.';
    return {
      data: null,
      diagnostic: {
        status: 'invalid',
        format,
        error: `Field "${fieldPath}": ${reason}`,
      },
    };
  }

  return {
    data: result.data,
    diagnostic: { status: 'valid', format },
  };
}

export function parseCompactEnvConfig(
  raw: string | undefined
): z.infer<typeof CompactConfigSchema> | null {
  return inspectCompactEnvConfig(raw).data;
}

export function resolvePapiHostEnv(
  env: Record<string, string | undefined> = process.env
): ResolvedPapiHostEnv {
  const { data: compact, diagnostic: compactDiagnostic } = inspectCompactEnvConfig(
    env.PAPIHOST_CONFIG
  );

  const adminPasscode = (compact?.admin || '').trim();
  const mcpToken = (compact?.mcp || '').trim();

  const explicitEnc =
    compact?.key && compact.key.trim().length >= 16 ? compact.key.trim() : '';

  // Auto-derive a deterministic encryption seed from compact secrets
  const encryptionSeed =
    explicitEnc ||
    (adminPasscode || mcpToken ? `derived:${adminPasscode}:${mcpToken}` : '');

  const hosts: ResolvedEnvHost[] = [];
  const seenIds = new Set<string>();
  const seenUrls = new Set<string>();

  const pushHost = (item: {
    id?: string;
    name?: string;
    url: string;
    key: string;
    secret: string;
    env?: 'production' | 'staging' | 'development';
    provider?: string;
    ro?: boolean;
  }) => {
    const normalizedUrl = item.url.trim().replace(/\/+$/, '');
    if (!normalizedUrl || seenUrls.has(normalizedUrl)) return;

    let id = buildDeterministicHostId(normalizedUrl, item.id, hosts.length);
    let suffix = 2;
    while (seenIds.has(id)) {
      id = `${buildDeterministicHostId(normalizedUrl, item.id, 0)}-${suffix}`;
      suffix++;
    }

    seenIds.add(id);
    seenUrls.add(normalizedUrl);
    hosts.push({
      id,
      name: (item.name || '').trim() || defaultHostNameFromUrl(normalizedUrl),
      endpointUrl: normalizedUrl,
      environment: item.env || 'production',
      provider: (item.provider || '').trim() || 'Environment Configured',
      apiKey: item.key.trim(),
      hmacSecret: item.secret.trim(),
      readOnly: Boolean(item.ro),
    });
  };

  if (compact?.host) {
    pushHost(compact.host);
  }
  if (compact?.hosts) {
    for (const h of compact.hosts) {
      pushHost(h);
    }
  }

  return {
    adminPasscode,
    mcpToken,
    encryptionSeed,
    hosts,
    compactConfigActive: compact !== null,
    compactDiagnostic,
  };
}
