export const PLUGIN_SCHEMA_VERSION = '1.0' as const;

export const ALLOWED_PLUGIN_CAPABILITIES = [
  'http_headers',
  'http_routes',
  'front_site_inject',
  'hooks',
  'mcp_tools',
  'storage',
  'storage_sqlite',
  'domain_zip_manifest',
  'cache_purge_path',
  'mail_send',
  'http_outbound',
  'secret_ref',
] as const;

export type PluginCapability = (typeof ALLOWED_PLUGIN_CAPABILITIES)[number];

export const ALLOWED_PLUGIN_HOOKS = [
  'http.response_headers',
  'front_site.before_render',
  'front_site.after_render',
  'front_site.html_filter',
  'front_site.not_found',
  'seo.sitemap_urls',
  'seo.robots_txt',
  'cron.tick',
  'plugin.installed',
  'plugin.enabled',
  'plugin.disabled',
  'plugin.uninstalled',
  'plugin.settings_updated',
  'domain.published',
  'form.before_submit',
  'form.submitted',
] as const;

export type PluginHookName = (typeof ALLOWED_PLUGIN_HOOKS)[number];

export type PluginSettingType = 'string' | 'boolean' | 'number' | 'select' | 'json';

export interface PluginSettingField {
  key: string;
  label: string;
  type: PluginSettingType;
  description?: string;
  required?: boolean;
  default?: unknown;
  options?: string[];
}

export interface PluginRouteDescriptor {
  method: 'GET' | 'POST' | 'PUT' | 'DELETE' | 'PATCH' | 'ANY';
  path: string;
  public?: boolean;
}

export interface PluginMcpToolDescriptor {
  name: string;
  description: string;
  read_only?: boolean;
}

export interface PluginManifest {
  schema_version: '1.0';
  slug: string;
  name: string;
  version: string;
  description: string;
  author: string;
  homepage?: string;
  license?: string;
  min_php: string;
  entry: string;
  capabilities: PluginCapability[];
  hooks: PluginHookName[];
  routes: PluginRouteDescriptor[];
  mcp_tools: PluginMcpToolDescriptor[];
  settings_schema: PluginSettingField[];
  default_settings: Record<string, unknown>;
}

export interface ManifestValidationResult {
  ok: boolean;
  errors: string[];
  warnings: string[];
  normalized: PluginManifest | null;
}

export interface PhpSecurityFinding {
  file: string;
  line: number;
  severity: 'critical' | 'high' | 'medium';
  rule: string;
  message: string;
}

export interface PhpSecurityScanResult {
  ok: boolean;
  blocked: boolean;
  risk_level: 'clean' | 'medium' | 'high' | 'critical';
  findings: PhpSecurityFinding[];
  files_scanned: number;
}

export interface ResolvedRemotePluginUrl {
  ok: boolean;
  error?: string;
  sourceType: 'zip_url' | 'git';
  provider: 'github' | 'gitlab' | 'bitbucket' | 'codeberg' | 'direct';
  originalUrl: string;
  resolvedZipUrl: string;
  branch: string;
  subpath: string;
  host: string;
}

const SLUG_REGEX = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;
const SEMVER_REGEX = /^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?$/;
const MIN_PHP_REGEX = /^\d+\.\d+(?:\.\d+)?$/;
const SETTING_KEY_REGEX = /^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/;
const ALLOWED_METHODS = new Set(['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'ANY']);
const ALLOWED_SETTING_TYPES = new Set<PluginSettingType>(['string', 'boolean', 'number', 'select', 'json']);

export const STARTER_PLUGIN_MANIFEST: PluginManifest = {
  schema_version: '1.0',
  slug: 'hello-headers',
  name: 'Hello Headers',
  version: '1.0.0',
  description: 'Adds a custom response header and exposes a read-only MCP diagnostic tool.',
  author: 'PapiHost Admin',
  license: 'MIT',
  min_php: '8.1',
  entry: 'plugin.php',
  capabilities: ['http_headers', 'hooks', 'mcp_tools'],
  hooks: ['http.response_headers'],
  routes: [],
  mcp_tools: [
    {
      name: 'plugin_hello_headers_status',
      description: 'Inspect the active custom header value configured for Hello Headers.',
      read_only: true,
    },
  ],
  settings_schema: [
    {
      key: 'header_value',
      label: 'Header Value',
      type: 'string',
      description: 'Value emitted in the X-PapiHost-Plugin header.',
      required: true,
      default: 'hello-from-plugin',
    },
  ],
  default_settings: {
    header_value: 'hello-from-plugin',
  },
};

export function validatePluginManifest(input: unknown): ManifestValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];

  if (typeof input === 'string') {
    try {
      input = JSON.parse(input);
    } catch (err) {
      return {
        ok: false,
        errors: [`Invalid JSON: ${err instanceof Error ? err.message : 'parse failed'}`],
        warnings,
        normalized: null,
      };
    }
  }

  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return {
      ok: false,
      errors: ['plugin.json must be a JSON object.'],
      warnings,
      normalized: null,
    };
  }

  const raw = input as Record<string, unknown>;

  const schemaVersion = String(raw.schema_version ?? '').trim();
  if (schemaVersion !== PLUGIN_SCHEMA_VERSION) {
    errors.push(`schema_version must be "${PLUGIN_SCHEMA_VERSION}".`);
  }

  const slug = String(raw.slug ?? '').trim().toLowerCase();
  if (!SLUG_REGEX.test(slug)) {
    errors.push('slug must be lowercase alphanumeric with hyphens (2-64 chars, e.g. "security-headers").');
  }

  const name = String(raw.name ?? '').trim();
  if (name.length < 2 || name.length > 100) {
    errors.push('name must be between 2 and 100 characters.');
  }

  const version = String(raw.version ?? '').trim();
  if (!SEMVER_REGEX.test(version)) {
    errors.push('version must follow SemVer (e.g. "1.0.0").');
  }

  const description = String(raw.description ?? '').trim();
  if (description.length < 4 || description.length > 400) {
    errors.push('description must be between 4 and 400 characters.');
  }

  const author = String(raw.author ?? '').trim() || 'Unknown';
  const homepage = typeof raw.homepage === 'string' ? raw.homepage.trim() : '';
  if (homepage !== '' && !/^https?:\/\//i.test(homepage)) {
    errors.push('homepage must be a valid http:// or https:// URL when provided.');
  }
  const license = typeof raw.license === 'string' ? raw.license.trim() : '';

  const minPhp = String(raw.min_php ?? '8.1').trim();
  if (!MIN_PHP_REGEX.test(minPhp)) {
    errors.push('min_php must be a valid PHP version string (e.g. "8.1").');
  }

  const entry = String(raw.entry ?? 'plugin.php').trim().replace(/^\/+/, '');
  if (
    entry === '' ||
    entry.includes('..') ||
    entry.includes('\\') ||
    !entry.toLowerCase().endsWith('.php')
  ) {
    errors.push('entry must be a safe relative .php path inside the plugin archive (e.g. "plugin.php").');
  }

  // Capabilities
  const capabilities: PluginCapability[] = [];
  if (!Array.isArray(raw.capabilities)) {
    errors.push('capabilities must be an array.');
  } else {
    for (const item of raw.capabilities) {
      const cap = String(item ?? '').trim() as PluginCapability;
      if (!ALLOWED_PLUGIN_CAPABILITIES.includes(cap)) {
        errors.push(
          `Unknown capability "${cap}". Allowed: ${ALLOWED_PLUGIN_CAPABILITIES.join(', ')}.`
        );
      } else if (!capabilities.includes(cap)) {
        capabilities.push(cap);
      }
    }
  }

  // Hooks
  const hooks: PluginHookName[] = [];
  if (raw.hooks !== undefined) {
    if (!Array.isArray(raw.hooks)) {
      errors.push('hooks must be an array of hook names.');
    } else {
      for (const item of raw.hooks) {
        const hook = String(item ?? '').trim() as PluginHookName;
        if (!ALLOWED_PLUGIN_HOOKS.includes(hook)) {
          errors.push(`Unknown hook "${hook}". Allowed: ${ALLOWED_PLUGIN_HOOKS.join(', ')}.`);
        } else if (!hooks.includes(hook)) {
          hooks.push(hook);
        }
      }
    }
  }
  if (hooks.length > 0 && !capabilities.includes('hooks') && !capabilities.includes('http_headers') && !capabilities.includes('front_site_inject')) {
    warnings.push('Plugin declares hooks without declaring "hooks" capability.');
  }

  // Routes
  const routes: PluginRouteDescriptor[] = [];
  if (raw.routes !== undefined) {
    if (!Array.isArray(raw.routes)) {
      errors.push('routes must be an array.');
    } else {
      for (let i = 0; i < raw.routes.length; i++) {
        const r = raw.routes[i];
        if (!r || typeof r !== 'object' || Array.isArray(r)) {
          errors.push(`routes[${i}] must be an object.`);
          continue;
        }
        const rec = r as Record<string, unknown>;
        const method = String(rec.method ?? 'GET').trim().toUpperCase();
        const routePath = String(rec.path ?? '').trim();
        if (!ALLOWED_METHODS.has(method)) {
          errors.push(`routes[${i}].method "${method}" is invalid.`);
        }
        if (!routePath.startsWith('/') || routePath.includes('..') || routePath.length > 128) {
          errors.push(`routes[${i}].path must start with "/" and not contain "..".`);
        }
        routes.push({
          method: method as PluginRouteDescriptor['method'],
          path: routePath,
          public: Boolean(rec.public ?? false),
        });
      }
    }
  }
  if (routes.length > 0 && !capabilities.includes('http_routes')) {
    errors.push('Declaring routes requires the "http_routes" capability.');
  }

  // MCP tools
  const expectedPrefix = slug ? `plugin_${slug.replace(/-/g, '_')}_` : 'plugin_';
  const mcpTools: PluginMcpToolDescriptor[] = [];
  if (raw.mcp_tools !== undefined) {
    if (!Array.isArray(raw.mcp_tools)) {
      errors.push('mcp_tools must be an array.');
    } else {
      for (let i = 0; i < raw.mcp_tools.length; i++) {
        const t = raw.mcp_tools[i];
        if (!t || typeof t !== 'object' || Array.isArray(t)) {
          errors.push(`mcp_tools[${i}] must be an object.`);
          continue;
        }
        const rec = t as Record<string, unknown>;
        const toolName = String(rec.name ?? '').trim();
        const toolDesc = String(rec.description ?? '').trim();
        if (!toolName.startsWith(expectedPrefix) || !/^plugin_[a-z0-9_]{3,80}$/.test(toolName)) {
          errors.push(
            `mcp_tools[${i}].name "${toolName}" must start with "${expectedPrefix}" and contain only lowercase letters, digits, and underscores.`
          );
        }
        if (toolDesc.length < 4) {
          errors.push(`mcp_tools[${i}].description must be at least 4 characters.`);
        }
        mcpTools.push({
          name: toolName,
          description: toolDesc,
          read_only: rec.read_only !== undefined ? Boolean(rec.read_only) : true,
        });
      }
    }
  }
  if (mcpTools.length > 0 && !capabilities.includes('mcp_tools')) {
    errors.push('Declaring mcp_tools requires the "mcp_tools" capability.');
  }

  // Settings schema (array of field objects)
  const settingsSchema: PluginSettingField[] = [];
  const seenKeys = new Set<string>();
  if (raw.settings_schema !== undefined) {
    if (!Array.isArray(raw.settings_schema)) {
      errors.push('settings_schema must be an array of field definitions.');
    } else {
      for (let i = 0; i < raw.settings_schema.length; i++) {
        const f = raw.settings_schema[i];
        if (!f || typeof f !== 'object' || Array.isArray(f)) {
          errors.push(`settings_schema[${i}] must be an object.`);
          continue;
        }
        const rec = f as Record<string, unknown>;
        const key = String(rec.key ?? '').trim();
        const label = String(rec.label ?? key).trim();
        const type = String(rec.type ?? 'string').trim() as PluginSettingType;
        if (!SETTING_KEY_REGEX.test(key)) {
          errors.push(`settings_schema[${i}].key "${key}" is invalid.`);
        } else if (seenKeys.has(key)) {
          errors.push(`Duplicate settings_schema key "${key}".`);
        } else {
          seenKeys.add(key);
        }
        if (!ALLOWED_SETTING_TYPES.has(type)) {
          errors.push(
            `settings_schema[${i}].type "${type}" must be one of string, boolean, number, select, json.`
          );
        }
        const options = Array.isArray(rec.options)
          ? rec.options.map((o) => String(o))
          : undefined;
        if (type === 'select' && (!options || options.length === 0)) {
          errors.push(`settings_schema[${i}] of type "select" requires a non-empty options array.`);
        }
        settingsSchema.push({
          key,
          label,
          type,
          ...(typeof rec.description === 'string' ? { description: rec.description } : {}),
          ...(rec.required !== undefined ? { required: Boolean(rec.required) } : {}),
          ...(rec.default !== undefined ? { default: rec.default } : {}),
          ...(options ? { options } : {}),
        });
      }
    }
  }

  const defaultSettings: Record<string, unknown> = {};
  if (raw.default_settings !== undefined) {
    if (typeof raw.default_settings !== 'object' || raw.default_settings === null || Array.isArray(raw.default_settings)) {
      errors.push('default_settings must be an object.');
    } else {
      Object.assign(defaultSettings, raw.default_settings);
    }
  }
  for (const field of settingsSchema) {
    if (!(field.key in defaultSettings) && field.default !== undefined) {
      defaultSettings[field.key] = field.default;
    }
  }

  if (errors.length > 0) {
    return { ok: false, errors, warnings, normalized: null };
  }

  const normalized: PluginManifest = {
    schema_version: '1.0',
    slug,
    name,
    version,
    description,
    author,
    ...(homepage ? { homepage } : {}),
    ...(license ? { license } : {}),
    min_php: minPhp,
    entry,
    capabilities,
    hooks,
    routes,
    mcp_tools: mcpTools,
    settings_schema: settingsSchema,
    default_settings: defaultSettings,
  };

  return { ok: true, errors: [], warnings, normalized };
}

/**
 * Strips PHP comments (line and block) and single/double-quoted string literals
 * while preserving newline counts and shell backticks so static regex checks
 * avoid false positives on comments or documentation strings.
 */
export function stripPhpCommentsAndStrings(code: string): string {
  let out = '';
  let i = 0;
  const len = code.length;

  while (i < len) {
    const ch = code[i];
    const next = i + 1 < len ? code[i + 1] : '';

    // Block comment /* ... */
    if (ch === '/' && next === '*') {
      out += '  ';
      i += 2;
      while (i < len) {
        if (code[i] === '*' && i + 1 < len && code[i + 1] === '/') {
          out += '  ';
          i += 2;
          break;
        }
        out += code[i] === '\n' ? '\n' : ' ';
        i++;
      }
      continue;
    }

    // Line comment // ... or # ...
    if ((ch === '/' && next === '/') || (ch === '#' && next !== '[')) {
      while (i < len && code[i] !== '\n') {
        out += ' ';
        i++;
      }
      continue;
    }

    // Single or double quoted string literal (preserve backticks!)
    if (ch === "'" || ch === '"') {
      const quote = ch;
      out += quote;
      i++;
      while (i < len) {
        const c = code[i];
        if (c === '\\' && i + 1 < len) {
          out += code[i + 1] === '\n' ? ' \n' : '  ';
          i += 2;
          continue;
        }
        if (c === quote) {
          out += quote;
          i++;
          break;
        }
        out += c === '\n' ? '\n' : ' ';
        i++;
      }
      continue;
    }

    out += ch;
    i++;
  }

  return out;
}

const CRITICAL_PATTERNS: Array<{ rule: string; regex: RegExp; message: string }> = [
  { rule: 'php.eval', regex: /\beval\s*\(/gi, message: 'eval() dynamic code execution is blocked.' },
  { rule: 'php.exec', regex: /\bexec\s*\(/gi, message: 'exec() shell command execution is blocked.' },
  { rule: 'php.shell_exec', regex: /\bshell_exec\s*\(/gi, message: 'shell_exec() command execution is blocked.' },
  { rule: 'php.system', regex: /\bsystem\s*\(/gi, message: 'system() OS command execution is blocked.' },
  { rule: 'php.passthru', regex: /\bpassthru\s*\(/gi, message: 'passthru() OS command execution is blocked.' },
  { rule: 'php.proc_open', regex: /\bproc_open\s*\(/gi, message: 'proc_open() process spawning is blocked.' },
  { rule: 'php.popen', regex: /\bpopen\s*\(/gi, message: 'popen() process spawning is blocked.' },
  { rule: 'php.pcntl_exec', regex: /\bpcntl_exec\s*\(/gi, message: 'pcntl_exec() is blocked.' },
  { rule: 'php.create_function', regex: /\bcreate_function\s*\(/gi, message: 'create_function() is blocked.' },
  { rule: 'php.dl', regex: /\bdl\s*\(/gi, message: 'dl() dynamic extension loading is blocked.' },
  { rule: 'php.putenv', regex: /\bputenv\s*\(/gi, message: 'putenv() environment mutation is blocked.' },
  { rule: 'php.backtick', regex: /`[^`\n]+`/g, message: 'Shell backtick execution (`...`) is blocked.' },
];

const HIGH_PATTERNS: Array<{ rule: string; regex: RegExp; message: string }> = [
  { rule: 'php.unserialize', regex: /\bunserialize\s*\(/gi, message: 'unserialize() can lead to PHP object injection; prefer json_decode().' },
  { rule: 'php.assert', regex: /\bassert\s*\(/gi, message: 'assert() should not be used in production plugins.' },
  { rule: 'php.dynamic_include', regex: /\b(?:include|require|include_once|require_once)\s*\(?\s*\$/gi, message: 'Dynamic include/require with variable path.' },
];

const MEDIUM_PATTERNS: Array<{ rule: string; regex: RegExp; message: string }> = [
  { rule: 'php.curl_exec', regex: /\bcurl_exec\s*\(/gi, message: 'Outbound network call via curl_exec(); validate destinations against SSRF.' },
  { rule: 'php.file_put_contents', regex: /\bfile_put_contents\s*\(/gi, message: 'Direct filesystem write; prefer PluginContext KV storage.' },
  { rule: 'php.unlink', regex: /\bunlink\s*\(/gi, message: 'Direct filesystem unlink call detected.' },
];

function computeLineNumber(text: string, index: number): number {
  let line = 1;
  for (let i = 0; i < index && i < text.length; i++) {
    if (text[i] === '\n') line++;
  }
  return line;
}

export function scanPhpPluginFiles(files: Record<string, string>): PhpSecurityScanResult {
  const findings: PhpSecurityFinding[] = [];
  let filesScanned = 0;

  for (const [filePath, source] of Object.entries(files)) {
    if (!/\.(php|phtml|inc)$/i.test(filePath)) {
      continue;
    }
    filesScanned++;
    const stripped = stripPhpCommentsAndStrings(source);

    const runGroup = (
      patterns: Array<{ rule: string; regex: RegExp; message: string }>,
      severity: PhpSecurityFinding['severity']
    ) => {
      for (const p of patterns) {
        p.regex.lastIndex = 0;
        let match: RegExpExecArray | null;
        while ((match = p.regex.exec(stripped)) !== null) {
          if (p.rule !== 'php.backtick' && p.rule !== 'php.dynamic_include') {
            const prefix = stripped.slice(Math.max(0, match.index - 24), match.index);
            if (/(?:->|\?->|::|\bfunction\s+)\s*$/.test(prefix)) {
              continue;
            }
          }
          findings.push({
            file: filePath,
            line: computeLineNumber(stripped, match.index),
            severity,
            rule: p.rule,
            message: p.message,
          });
        }
      }
    };

    runGroup(CRITICAL_PATTERNS, 'critical');
    runGroup(HIGH_PATTERNS, 'high');
    runGroup(MEDIUM_PATTERNS, 'medium');
  }

  const hasCritical = findings.some((f) => f.severity === 'critical');
  const hasHigh = findings.some((f) => f.severity === 'high');
  const hasMedium = findings.some((f) => f.severity === 'medium');

  const risk_level: PhpSecurityScanResult['risk_level'] = hasCritical
    ? 'critical'
    : hasHigh
      ? 'high'
      : hasMedium
        ? 'medium'
        : 'clean';

  return {
    ok: !hasCritical,
    blocked: hasCritical,
    risk_level,
    findings,
    files_scanned: filesScanned,
  };
}

function isBlockedHostname(host: string): boolean {
  const lower = host.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    lower === 'localhost' ||
    lower.endsWith('.localhost') ||
    lower.endsWith('.local') ||
    lower.endsWith('.internal') ||
    lower === '::1' ||
    lower === '0.0.0.0'
  ) {
    return true;
  }

  // IPv4 private / loopback / link-local / metadata ranges
  const ipv4Match = lower.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4Match) {
    const [a, b] = [Number(ipv4Match[1]), Number(ipv4Match[2])];
    if (
      a === 10 ||
      a === 127 ||
      a === 0 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127)
    ) {
      return true;
    }
  }

  return false;
}

export function resolveRemotePluginUrl(
  rawUrl: string,
  explicitRef = '',
  explicitSubpath = ''
): ResolvedRemotePluginUrl {
  const trimmed = rawUrl.trim();
  const baseFail = (error: string): ResolvedRemotePluginUrl => ({
    ok: false,
    error,
    sourceType: 'zip_url',
    provider: 'direct',
    originalUrl: trimmed,
    resolvedZipUrl: '',
    branch: '',
    subpath: '',
    host: '',
  });

  if (!trimmed) {
    return baseFail('URL is required.');
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return baseFail('Invalid URL syntax.');
  }

  if (parsed.protocol !== 'https:') {
    return baseFail('Only https:// URLs are permitted for remote plugin downloads.');
  }

  if (parsed.username || parsed.password) {
    return baseFail('Embedded credentials in URLs are not permitted.');
  }

  const host = parsed.hostname.toLowerCase();
  if (isBlockedHostname(host)) {
    return baseFail(`Host "${host}" is blocked by SSRF protection (loopback/private network).`);
  }

  const cleanSubpath = (s: string) =>
    s
      .trim()
      .replace(/^\/+|\/+$/g, '')
      .replace(/\\/g, '/');

  const path = parsed.pathname.replace(/\/+$/, '');
  const refOverride = explicitRef.trim();
  const subOverride = cleanSubpath(explicitSubpath);

  if (subOverride.includes('..')) {
    return baseFail('Subpath cannot contain parent directory traversal ("..").');
  }

  // Direct .zip URL (including GitHub release assets or archive URLs)
  if (/\.zip$/i.test(path)) {
    return {
      ok: true,
      sourceType: 'zip_url',
      provider:
        host === 'github.com' || host.endsWith('.githubusercontent.com')
          ? 'github'
          : host === 'gitlab.com'
            ? 'gitlab'
            : host === 'bitbucket.org'
              ? 'bitbucket'
              : host === 'codeberg.org'
                ? 'codeberg'
                : 'direct',
      originalUrl: trimmed,
      resolvedZipUrl: parsed.toString(),
      branch: refOverride,
      subpath: subOverride,
      host,
    };
  }

  // GitHub repo / tree URL
  if (host === 'github.com') {
    const mTree = path.match(/^\/([^/]+)\/([^/]+?)(?:\.git)?\/tree\/([^/]+)(?:\/(.+))?$/);
    if (mTree) {
      const [, owner, repo, treeRef, treeSub = ''] = mTree;
      const ref = refOverride || treeRef;
      const subpath = subOverride || cleanSubpath(treeSub);
      return {
        ok: true,
        sourceType: 'git',
        provider: 'github',
        originalUrl: trimmed,
        resolvedZipUrl: `https://codeload.github.com/${owner}/${repo}/zip/${encodeURIComponent(ref)}`,
        branch: ref,
        subpath,
        host,
      };
    }

    const mRepo = path.match(/^\/([^/]+)\/([^/]+?)(?:\.git)?$/);
    if (mRepo) {
      const [, owner, repo] = mRepo;
      const ref = refOverride || 'main';
      return {
        ok: true,
        sourceType: 'git',
        provider: 'github',
        originalUrl: trimmed,
        resolvedZipUrl: `https://codeload.github.com/${owner}/${repo}/zip/${encodeURIComponent(ref)}`,
        branch: ref,
        subpath: subOverride,
        host,
      };
    }
  }

  // GitLab repo / tree URL
  if (host === 'gitlab.com') {
    const mTree = path.match(/^\/(.+?)\/-\/tree\/([^/]+)(?:\/(.+))?$/);
    if (mTree) {
      const [, projectPath, treeRef, treeSub = ''] = mTree;
      const cleanProj = projectPath.replace(/\.git$/, '');
      const repoName = cleanProj.split('/').pop() || 'repo';
      const ref = refOverride || treeRef;
      const subpath = subOverride || cleanSubpath(treeSub);
      return {
        ok: true,
        sourceType: 'git',
        provider: 'gitlab',
        originalUrl: trimmed,
        resolvedZipUrl: `https://gitlab.com/${cleanProj}/-/archive/${encodeURIComponent(ref)}/${repoName}-${encodeURIComponent(ref)}.zip`,
        branch: ref,
        subpath,
        host,
      };
    }

    const mRepo = path.match(/^\/([^/]+\/[^/]+(?:\/[^/]+)*?)(?:\.git)?$/);
    if (mRepo) {
      const cleanProj = mRepo[1];
      const repoName = cleanProj.split('/').pop() || 'repo';
      const ref = refOverride || 'main';
      return {
        ok: true,
        sourceType: 'git',
        provider: 'gitlab',
        originalUrl: trimmed,
        resolvedZipUrl: `https://gitlab.com/${cleanProj}/-/archive/${encodeURIComponent(ref)}/${repoName}-${encodeURIComponent(ref)}.zip`,
        branch: ref,
        subpath: subOverride,
        host,
      };
    }
  }

  // Bitbucket repo / src URL
  if (host === 'bitbucket.org') {
    const mTree = path.match(/^\/([^/]+)\/([^/]+?)(?:\.git)?\/src\/([^/]+)(?:\/(.+))?$/);
    if (mTree) {
      const [, owner, repo, treeRef, treeSub = ''] = mTree;
      const ref = refOverride || treeRef;
      const subpath = subOverride || cleanSubpath(treeSub);
      return {
        ok: true,
        sourceType: 'git',
        provider: 'bitbucket',
        originalUrl: trimmed,
        resolvedZipUrl: `https://bitbucket.org/${owner}/${repo}/get/${encodeURIComponent(ref)}.zip`,
        branch: ref,
        subpath,
        host,
      };
    }

    const mRepo = path.match(/^\/([^/]+)\/([^/]+?)(?:\.git)?$/);
    if (mRepo) {
      const [, owner, repo] = mRepo;
      const ref = refOverride || 'main';
      return {
        ok: true,
        sourceType: 'git',
        provider: 'bitbucket',
        originalUrl: trimmed,
        resolvedZipUrl: `https://bitbucket.org/${owner}/${repo}/get/${encodeURIComponent(ref)}.zip`,
        branch: ref,
        subpath: subOverride,
        host,
      };
    }
  }

  // Codeberg repo / src/branch URL
  if (host === 'codeberg.org') {
    const mTree = path.match(/^\/([^/]+)\/([^/]+?)(?:\.git)?\/src\/(?:branch|tag)\/([^/]+)(?:\/(.+))?$/);
    if (mTree) {
      const [, owner, repo, treeRef, treeSub = ''] = mTree;
      const ref = refOverride || treeRef;
      const subpath = subOverride || cleanSubpath(treeSub);
      return {
        ok: true,
        sourceType: 'git',
        provider: 'codeberg',
        originalUrl: trimmed,
        resolvedZipUrl: `https://codeberg.org/${owner}/${repo}/archive/${encodeURIComponent(ref)}.zip`,
        branch: ref,
        subpath,
        host,
      };
    }

    const mRepo = path.match(/^\/([^/]+)\/([^/]+?)(?:\.git)?$/);
    if (mRepo) {
      const [, owner, repo] = mRepo;
      const ref = refOverride || 'main';
      return {
        ok: true,
        sourceType: 'git',
        provider: 'codeberg',
        originalUrl: trimmed,
        resolvedZipUrl: `https://codeberg.org/${owner}/${repo}/archive/${encodeURIComponent(ref)}.zip`,
        branch: ref,
        subpath: subOverride,
        host,
      };
    }
  }

  return baseFail(
    'URL must be a direct HTTPS .zip archive or a supported Git repository URL (github.com, gitlab.com, bitbucket.org, codeberg.org).'
  );
}
