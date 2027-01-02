import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import JSZip from 'jszip';

export type PhpSrcExposure = 'public' | 'private';

export interface PhpSrcFileInfo {
  path: string;
  size: number;
  sha256: string;
  content: string;
  exposure: PhpSrcExposure;
}

export interface PhpFormEmailAliasOption {
  alias: string;
  email?: string;
}

export interface PhpFormWebhookAliasOption {
  alias: string;
  url: string;
  secret?: string;
}

export interface PhpConfigOptions {
  apiKey: string;
  hmacSecret: string;
  mcpToken?: string;
  siteRoot?: 'self_site' | 'public_html' | 'parent' | string;
  readOnly?: boolean;
  allowDbWrites?: boolean;
  contactFrom?: string;
  contactTo?: string;
  seoIndexing?: boolean;
  mailRateLimitPerHour?: number;
  mailAllowedDomains?: string[];
  workspaceQuotaMb?: number;
  formEmailAliases?: PhpFormEmailAliasOption[];
  formWebhookAliases?: PhpFormWebhookAliasOption[];
}

const PHP_SRC_ROOT = path.resolve(process.cwd(), 'php-src');

export function classifyPhpSrcExposure(relPath: string): PhpSrcExposure {
  const normalized = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
  return normalized.startsWith('public/') ? 'public' : 'private';
}

function resolvePhpSrcFile(relPath: string): string {
  const cleaned = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
  const resolved = path.resolve(PHP_SRC_ROOT, cleaned);
  if (resolved !== PHP_SRC_ROOT && !resolved.startsWith(PHP_SRC_ROOT + path.sep)) {
    throw new Error('Path traversal outside php-src is not allowed.');
  }
  return resolved;
}

function walkPhpSrc(dir: string, acc: PhpSrcFileInfo[]): void {
  if (!fs.existsSync(dir)) return;
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkPhpSrc(full, acc);
    } else if (entry.isFile()) {
      const rel = path.relative(PHP_SRC_ROOT, full).replace(/\\/g, '/');
      const buf = fs.readFileSync(full);
      acc.push({
        path: rel,
        size: buf.byteLength,
        sha256: crypto.createHash('sha256').update(buf).digest('hex'),
        content: buf.toString('utf8'),
        exposure: classifyPhpSrcExposure(rel),
      });
    }
  }
}

export function listPhpSrcFiles(): PhpSrcFileInfo[] {
  const files: PhpSrcFileInfo[] = [];
  walkPhpSrc(PHP_SRC_ROOT, files);
  files.sort((a, b) => {
    if (a.exposure !== b.exposure) {
      return a.exposure === 'public' ? -1 : 1;
    }
    return a.path.localeCompare(b.path);
  });
  return files;
}

export function readPhpSrcFile(relPath: string): PhpSrcFileInfo | null {
  const full = resolvePhpSrcFile(relPath);
  if (!fs.existsSync(full) || !fs.statSync(full).isFile()) return null;
  const buf = fs.readFileSync(full);
  const rel = path.relative(PHP_SRC_ROOT, full).replace(/\\/g, '/');
  return {
    path: rel,
    size: buf.byteLength,
    sha256: crypto.createHash('sha256').update(buf).digest('hex'),
    content: buf.toString('utf8'),
    exposure: classifyPhpSrcExposure(rel),
  };
}

const ALLOWED_AGENT_EXACT_PATHS = new Set<string>([
  'bootstrap.php',
  'README.md',
  'public/index.php',
  'public/.htaccess',
  'public/cache/public/.htaccess',
  'config/config.example.php',
  'config/.htaccess',
  'storage/.htaccess',
]);

export interface AgentUpgradeFileEntry {
  path: string;
  content: string;
  encoding: 'utf-8';
  sha256: string;
}

/**
 * Mirrors php-src/src/Deployer.php::isAllowedAgentRuntimePath() so the console
 * only packages canonical runtime files accepted by the remote PHP agent
 * (never config/config.php, storage data, test suites, or local shell scripts).
 */
export function isAllowedAgentRuntimePath(relPath: string): boolean {
  const rel = relPath.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  if (!rel || rel.includes('..') || rel.includes('\0') || rel.includes('//')) {
    return false;
  }
  if (ALLOWED_AGENT_EXACT_PATHS.has(rel)) {
    return true;
  }
  if (/^src\/(?:[A-Za-z0-9_]{1,64}\/){0,3}[A-Za-z0-9_]{1,64}\.php$/.test(rel)) {
    return true;
  }
  if (/^bin\/(?:[A-Za-z0-9_]{1,64}\/){0,2}[A-Za-z0-9_]{1,64}\.php$/.test(rel)) {
    return true;
  }
  return false;
}

/**
 * Returns the canonical php-src runtime files eligible for remote PHP agent self-upgrade.
 * Explicitly excludes config/config.php, runtime storage data, test scripts, and shell utilities.
 */
export function buildAgentUpgradeFiles(): AgentUpgradeFileEntry[] {
  return listPhpSrcFiles()
    .filter((file) => isAllowedAgentRuntimePath(file.path))
    .map((file) => ({
      path: file.path,
      content: file.content,
      encoding: 'utf-8' as const,
      sha256: file.sha256,
    }));
}

/**
 * Step 1 bootstrap payload containing only src/Deployer.php.
 * Legacy remote agents always permit src/Deployer.php, allowing an in-place
 * self-upgrade of the allowlist before pushing nested runtime files in Step 2.
 */
export function buildAgentBootstrapFiles(): AgentUpgradeFileEntry[] {
  const deployer = readPhpSrcFile('src/Deployer.php');
  if (!deployer) {
    throw new Error('Bundled php-src/src/Deployer.php not found.');
  }
  return [
    {
      path: deployer.path,
      content: deployer.content,
      encoding: 'utf-8' as const,
      sha256: deployer.sha256,
    },
  ];
}

function escapePhpSingleQuote(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

const FORM_ALIAS_KEY_REGEX = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const SIMPLE_EMAIL_REGEX = /^[^\s@\r\n]+@[^\s@\r\n]+\.[^\s@\r\n]+$/;

function formatFormEmailAliasesPhp(
  entries: PhpFormEmailAliasOption[] | undefined,
  fallbackTo: string
): string {
  const defaultExpr = `getenv('CONTACT_TO_EMAIL') ?: (getenv('MAIL_TO') ?: '${fallbackTo}')`;
  if (entries === undefined) {
    return `[
            'sales' => ${defaultExpr},
            'support' => ${defaultExpr},
        ]`;
  }

  const deduped = new Map<string, string>();
  for (const item of entries) {
    const key = (item.alias || '').trim().toLowerCase();
    if (!FORM_ALIAS_KEY_REGEX.test(key)) continue;
    const rawEmail = (item.email || '').trim().replace(/[\r\n]+/g, '');
    if (rawEmail === '') {
      deduped.set(key, defaultExpr);
    } else if (SIMPLE_EMAIL_REGEX.test(rawEmail)) {
      deduped.set(key, `'${escapePhpSingleQuote(rawEmail)}'`);
    }
  }

  if (deduped.size === 0) {
    return '[]';
  }

  const lines = Array.from(deduped.entries()).map(
    ([key, expr]) => `            '${escapePhpSingleQuote(key)}' => ${expr},`
  );
  return `[\n${lines.join('\n')}\n        ]`;
}

function formatFormWebhookAliasesPhp(entries: PhpFormWebhookAliasOption[] | undefined): string {
  if (!entries || entries.length === 0) {
    return '[]';
  }

  const deduped = new Map<string, { url: string; secret: string }>();
  for (const item of entries) {
    const key = (item.alias || '').trim().toLowerCase();
    if (!FORM_ALIAS_KEY_REGEX.test(key)) continue;
    const rawUrl = (item.url || '').trim().replace(/[\r\n]+/g, '');
    if (!rawUrl) continue;
    try {
      const parsed = new URL(rawUrl);
      if (parsed.protocol !== 'https:') continue;
    } catch {
      continue;
    }
    const secret = (item.secret || '').trim().replace(/[\r\n]+/g, '');
    deduped.set(key, { url: rawUrl, secret });
  }

  if (deduped.size === 0) {
    return '[]';
  }

  const blocks = Array.from(deduped.entries()).map(
    ([key, cfg]) => `            '${escapePhpSingleQuote(key)}' => [
                'url' => '${escapePhpSingleQuote(cfg.url)}',
                'secret' => '${escapePhpSingleQuote(cfg.secret)}',
            ],`
  );
  return `[\n${blocks.join('\n')}\n        ]`;
}

export function generateConfigPhpContent(options: PhpConfigOptions): string {
  const siteRootExpr =
    options.siteRoot === 'parent'
      ? 'dirname($baseDir)'
      : options.siteRoot === 'public_html'
        ? "dirname($baseDir) . '/public_html'"
        : options.siteRoot === 'self_site' || !options.siteRoot
          ? "$baseDir . '/site'"
          : `'${escapePhpSingleQuote(options.siteRoot)}'`;

  const fallbackFrom = escapePhpSingleQuote((options.contactFrom || '').trim() || 'contact@applh.com');
  const fallbackTo = escapePhpSingleQuote((options.contactTo || '').trim() || 'contact@applh.com');
  const mcpTokenValue = escapePhpSingleQuote(
    (options.mcpToken || '').trim() || 'REPLACE_WITH_GENERATED_MCP_TOKEN'
  );
  const mailRateLimit = Math.max(1, Math.min(500, Math.round(options.mailRateLimitPerHour ?? 30)));
  const workspaceQuotaMb = Math.max(1, Math.min(250, Math.round(options.workspaceQuotaMb ?? 25)));
  const allowedDomainsPhp = (options.mailAllowedDomains || [])
    .map((d) => d.trim().toLowerCase().replace(/^@/, ''))
    .filter((d) => /^[a-z0-9.-]+\.[a-z]{2,}$/.test(d))
    .map((d) => `'${escapePhpSingleQuote(d)}'`)
    .join(', ');
  const formEmailAliasesPhp = formatFormEmailAliasesPhp(options.formEmailAliases, fallbackTo);
  const formWebhookAliasesPhp = formatFormWebhookAliasesPhp(options.formWebhookAliases);

  return `<?php
declare(strict_types=1);

/**
 * Generated PapiHost Agent Configuration (Confidential — Keep Outside public/)
 */

$baseDir = dirname(__DIR__);

return [
    'api_key' => '${escapePhpSingleQuote(options.apiKey)}',
    'hmac_secret' => '${escapePhpSingleQuote(options.hmacSecret)}',
    'site_root' => ${siteRootExpr},
    'data_dir' => $baseDir . '/storage/data',
    'backup_dir' => $baseDir . '/storage/backups',
    'workspaces_dir' => $baseDir . '/storage/workspaces',
    'read_only' => ${options.readOnly ? 'true' : 'false'},
    'allow_db_writes' => ${options.allowDbWrites ? 'true' : 'false'},
    'allowed_ips' => [],
    'max_file_bytes' => 5 * 1024 * 1024,
    'rate_limit_per_min' => 120,
    'timestamp_tolerance_sec' => 300,
    'db' => [
        'dsn' => 'sqlite:' . $baseDir . '/storage/data/app.sqlite',
        'username' => '',
        'password' => '',
    ],
    'mariadb' => [
        'enabled' => true,
        'sqlite_path' => $baseDir . '/storage/data/mariadb.sqlite',
        'default_connect_timeout_sec' => 5,
        'databases' => [],
        'grants' => [],
    ],
    'error_log_path' => '',
    'cron_jobs' => [],
    'contact' => [
        'from' => getenv('CONTACT_FROM_EMAIL') ?: (getenv('MAIL_FROM') ?: '${fallbackFrom}'),
        'to' => getenv('CONTACT_TO_EMAIL') ?: (getenv('MAIL_TO') ?: '${fallbackTo}'),
    ],
    'mail' => [
        'enabled' => true,
        'from' => getenv('MAIL_FROM') ?: '${fallbackFrom}',
        'from_name' => 'PapiHost',
        'rate_limit_per_hour' => ${mailRateLimit},
        'allowed_domains' => [${allowedDomainsPhp}],
        'smtp' => [
            'host' => getenv('SMTP_HOST') ?: '',
            'port' => (int) (getenv('SMTP_PORT') ?: 587),
            'encryption' => getenv('SMTP_ENCRYPTION') ?: 'starttls',
            'username' => getenv('SMTP_USER') ?: '',
            'password' => getenv('SMTP_PASS') ?: '',
            'timeout' => 15,
        ],
    ],
    'workspaces' => [
        'default_quota_bytes' => ${workspaceQuotaMb} * 1024 * 1024,
        'max_quota_bytes' => 250 * 1024 * 1024,
        'max_dbs_per_member' => 10,
        'max_vfs_entries' => 500,
        'max_single_file_bytes' => 25 * 1024 * 1024,
        'max_import_zip_bytes' => 50 * 1024 * 1024,
        'allow_db_writes' => true,
    ],
    'deploy' => [
        'max_zip_bytes' => 50 * 1024 * 1024,
        'max_uncompressed_bytes' => 150 * 1024 * 1024,
        'max_single_file_bytes' => 20 * 1024 * 1024,
        'max_zip_files' => 3000,
        'allowed_zip_hosts' => [
            'github.com',
            'codeload.github.com',
            'objects.githubusercontent.com',
            'release-assets.githubusercontent.com',
            'gitlab.com',
        ],
    ],
    'mcp' => [
        'enabled' => true,
        'token' => getenv('PAPIHOST_MCP_TOKEN') ?: '${mcpTokenValue}',
        'tokens' => [],
        'allowed_origins' => [],
    ],
    'seo' => [
        'allow_bots' => ${options.seoIndexing ? 'true' : 'false'},
    ],
    'forms' => [
        'enabled' => true,
        'builder_enabled' => true,
        'builder_path' => '/forms-builder',
        'email_aliases' => ${formEmailAliasesPhp},
        'webhook_aliases' => ${formWebhookAliasesPhp},
    ],
    'plugins' => [
        'enabled' => true,
        'safe_mode' => false,
        'storage_dir' => $baseDir . '/storage/plugins',
        'sqlite_path' => $baseDir . '/storage/data/plugins.sqlite',
        'max_zip_mb' => 15,
        'max_uncompressed_mb' => 50,
        'max_files' => 1500,
        'allow_url_install' => true,
        'allowed_zip_hosts' => [
            'github.com',
            'api.github.com',
            'codeload.github.com',
            'objects.githubusercontent.com',
            'release-assets.githubusercontent.com',
            'gitlab.com',
            'bitbucket.org',
            'codeberg.org',
        ],
        'block_high_risk_php' => true,
        'max_runtime_errors' => 5,
        'signing' => [
            'require_signature' => false,
            'trusted_public_keys' => [
                // 'org-release-2026' => 'BASE64_OR_HEX_32_BYTE_ED25519_PUBLIC_KEY',
            ],
        ],
        'git_credentials' => [
            // 'github-private' => [
            //     'type' => 'bearer',
            //     'token' => getenv('PAPIHOST_GIT_TOKEN') ?: '',
            //     'allowed_hosts' => ['github.com', 'api.github.com', 'codeload.github.com'],
            // ],
        ],
        'registries' => [],
        'allowed_registry_hosts' => [
            'github.com',
            'raw.githubusercontent.com',
            'gitlab.com',
            'codeberg.org',
        ],
    ],
    'hub' => [
        'enabled' => true,
        'storage_driver' => 'sqlite',
        'sqlite_path' => $baseDir . '/storage/data/hub.sqlite',
        'mariadb_alias' => null,
        'table_prefix' => 'hub_',
        'require_approval' => false,
        'allow_collaborative_edits' => true,
        'max_standard_bytes' => 48 * 1024,
        'max_feature_bytes' => 16 * 1024,
        'github_reader_enabled' => true,
        'github_token' => getenv('GITHUB_TOKEN') ?: '',
        'github_cache_ttl_sec' => 300,
        'github_allowed_repos' => [],
        'ci_ingest_token' => getenv('PAPIHOST_CI_INGEST_TOKEN') ?: '',
        'ci_max_runs_per_project' => 50,
        'ci_retention_days' => 30,
    ],
];
`;
}

export async function buildPhpSrcZip(options?: {
  apiKey?: string;
  hmacSecret?: string;
  mcpToken?: string;
  siteRoot?: string;
  readOnly?: boolean;
  allowDbWrites?: boolean;
  contactFrom?: string;
  contactTo?: string;
  seoIndexing?: boolean;
  mailRateLimitPerHour?: number;
  mailAllowedDomains?: string[];
  workspaceQuotaMb?: number;
  formEmailAliases?: PhpFormEmailAliasOption[];
  formWebhookAliases?: PhpFormWebhookAliasOption[];
}): Promise<Buffer> {
  const zip = new JSZip();
  const files = listPhpSrcFiles();

  for (const file of files) {
    zip.file(`papihost-php/${file.path}`, file.content);
  }

  // Ensure runtime private storage directories exist outside public/
  zip.folder('papihost-php/storage/data');
  zip.folder('papihost-php/storage/backups');
  zip.folder('papihost-php/storage/workspaces');
  zip.folder('papihost-php/storage/plugins');

  // Optionally generate a ready-to-upload config/config.php (outside public/) inside the downloaded archive only
  if (options?.apiKey && options?.hmacSecret) {
    const configPhp = generateConfigPhpContent({
      apiKey: options.apiKey,
      hmacSecret: options.hmacSecret,
      mcpToken: options.mcpToken,
      siteRoot: options.siteRoot,
      readOnly: options.readOnly,
      allowDbWrites: options.allowDbWrites,
      contactFrom: options.contactFrom,
      contactTo: options.contactTo,
      seoIndexing: options.seoIndexing,
      mailRateLimitPerHour: options.mailRateLimitPerHour,
      mailAllowedDomains: options.mailAllowedDomains,
      workspaceQuotaMb: options.workspaceQuotaMb,
      formEmailAliases: options.formEmailAliases,
      formWebhookAliases: options.formWebhookAliases,
    });
    zip.file('papihost-php/config/config.php', configPhp);
  }

  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}
