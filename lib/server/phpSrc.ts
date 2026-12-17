import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import JSZip from 'jszip';

export interface PhpSrcFileInfo {
  path: string;
  size: number;
  sha256: string;
  content: string;
}

const PHP_SRC_ROOT = path.resolve(process.cwd(), 'php-src');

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
      });
    }
  }
}

export function listPhpSrcFiles(): PhpSrcFileInfo[] {
  const files: PhpSrcFileInfo[] = [];
  walkPhpSrc(PHP_SRC_ROOT, files);
  files.sort((a, b) => a.path.localeCompare(b.path));
  return files;
}

export function readPhpSrcFile(relPath: string): PhpSrcFileInfo | null {
  const full = resolvePhpSrcFile(relPath);
  if (!fs.existsSync(full) || !fs.statSync(full).isFile()) return null;
  const buf = fs.readFileSync(full);
  return {
    path: path.relative(PHP_SRC_ROOT, full).replace(/\\/g, '/'),
    size: buf.byteLength,
    sha256: crypto.createHash('sha256').update(buf).digest('hex'),
    content: buf.toString('utf8'),
  };
}

function escapePhpSingleQuote(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

export async function buildPhpSrcZip(options?: {
  apiKey?: string;
  hmacSecret?: string;
  siteRoot?: string;
  readOnly?: boolean;
  allowDbWrites?: boolean;
}): Promise<Buffer> {
  const zip = new JSZip();
  const files = listPhpSrcFiles();

  for (const file of files) {
    zip.file(`papihost-php/${file.path}`, file.content);
  }

  // Optionally generate a ready-to-upload config.php inside the downloaded archive only
  if (options?.apiKey && options?.hmacSecret) {
    const siteRootExpr =
      options.siteRoot === 'parent'
        ? "dirname(__DIR__)"
        : options.siteRoot === 'self_site' || !options.siteRoot
          ? "__DIR__ . '/site'"
          : `'${escapePhpSingleQuote(options.siteRoot)}'`;

    const configPhp = `<?php
declare(strict_types=1);

return [
    'api_key' => '${escapePhpSingleQuote(options.apiKey)}',
    'hmac_secret' => '${escapePhpSingleQuote(options.hmacSecret)}',
    'site_root' => ${siteRootExpr},
    'data_dir' => __DIR__ . '/.papihost-data',
    'backup_dir' => __DIR__ . '/.papihost-backups',
    'read_only' => ${options.readOnly ? 'true' : 'false'},
    'allow_db_writes' => ${options.allowDbWrites ? 'true' : 'false'},
    'allowed_ips' => [],
    'max_file_bytes' => 5 * 1024 * 1024,
    'rate_limit_per_min' => 120,
    'timestamp_tolerance_sec' => 300,
    'db' => [
        'dsn' => 'sqlite:' . __DIR__ . '/.papihost-data/app.sqlite',
        'username' => '',
        'password' => '',
    ],
    'error_log_path' => '',
    'cron_jobs' => [],
];
`;
    zip.file('papihost-php/config.php', configPhp);
  }

  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}
