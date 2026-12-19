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

export interface PhpConfigOptions {
  apiKey: string;
  hmacSecret: string;
  siteRoot?: 'self_site' | 'public_html' | 'parent' | string;
  readOnly?: boolean;
  allowDbWrites?: boolean;
  contactFrom?: string;
  contactTo?: string;
  seoIndexing?: boolean;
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

function escapePhpSingleQuote(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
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
    'error_log_path' => '',
    'cron_jobs' => [],
    'contact' => [
        'from' => getenv('CONTACT_FROM_EMAIL') ?: (getenv('MAIL_FROM') ?: '${fallbackFrom}'),
        'to' => getenv('CONTACT_TO_EMAIL') ?: (getenv('MAIL_TO') ?: '${fallbackTo}'),
    ],
    'seo' => [
        'allow_bots' => ${options.seoIndexing ? 'true' : 'false'},
    ],
];
`;
}

export async function buildPhpSrcZip(options?: {
  apiKey?: string;
  hmacSecret?: string;
  siteRoot?: string;
  readOnly?: boolean;
  allowDbWrites?: boolean;
  contactFrom?: string;
  contactTo?: string;
  seoIndexing?: boolean;
}): Promise<Buffer> {
  const zip = new JSZip();
  const files = listPhpSrcFiles();

  for (const file of files) {
    zip.file(`papihost-php/${file.path}`, file.content);
  }

  // Ensure runtime private storage directories exist outside public/
  zip.folder('papihost-php/storage/data');
  zip.folder('papihost-php/storage/backups');

  // Optionally generate a ready-to-upload config/config.php (outside public/) inside the downloaded archive only
  if (options?.apiKey && options?.hmacSecret) {
    const configPhp = generateConfigPhpContent({
      apiKey: options.apiKey,
      hmacSecret: options.hmacSecret,
      siteRoot: options.siteRoot,
      readOnly: options.readOnly,
      allowDbWrites: options.allowDbWrites,
      contactFrom: options.contactFrom,
      contactTo: options.contactTo,
      seoIndexing: options.seoIndexing,
    });
    zip.file('papihost-php/config/config.php', configPhp);
  }

  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}
