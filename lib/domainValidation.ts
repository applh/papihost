import { normalizeSiteMountPrefix } from './pluginManifest';

export type ManagedDomainMode = 'single_html' | 'proxy' | 'zip_site' | 'plugin_site';
export type ProxyPathMode = 'passthrough' | 'root_only';
export type ZipSourceType = 'upload' | 'github' | 'url';
export type PluginSiteIsolatedStorageMode = 'per_domain' | 'shared';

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
  zipDocroot?: string;
  zipSpaFallback?: boolean;
  zipSourceType?: ZipSourceType;
  zipSourceUrl?: string;
  pluginSlug?: string;
  pluginVersion?: string;
  pluginMountPrefix?: string;
  pluginDynamicFallback?: boolean;
  pluginCacheHtml?: boolean;
  pluginIsolatedStorage?: PluginSiteIsolatedStorageMode;
  pluginSafeModeStaticFallback?: boolean;
  notes: string;
}

export interface DomainValidationResult {
  ok: boolean;
  errors: string[];
  normalizedHost: string;
  normalizedAliases: string[];
  normalizedProxyUrl: string | null;
  normalizedZipDocroot: string;
  normalizedPluginSlug: string;
  normalizedPluginMountPrefix: string;
  htmlByteLength: number;
}

export interface ZipFolderNode {
  path: string;
  name: string;
  depth: number;
  direct_files: number;
  total_files: number;
  total_bytes: number;
  has_index_html: boolean;
  sample_files: string[];
}

export interface ZipTreeEntryInput {
  path: string;
  dir?: boolean;
  size?: number;
}

export interface ZipDetectedForm {
  id: string;
  path: string;
  docroot: string;
  valid?: boolean;
  title?: string;
  fields_count?: number;
  actions?: string[];
  errors?: string[];
}

export interface ZipFolderTreeSummary {
  ok: boolean;
  errors: string[];
  total_entries: number;
  servable_files: number;
  servable_bytes: number;
  total_uncompressed_bytes: number;
  folders: ZipFolderNode[];
  candidate_docroots: string[];
  suggested_docroot: string;
  warnings: string[];
  skipped_executables: string[];
  skipped_executables_count: number;
  skipped_dotfiles_count: number;
  skipped_macos_count: number;
  detected_forms: ZipDetectedForm[];
  detected_forms_count: number;
}

export interface ParsedRemoteZipUrl {
  ok: true;
  sourceType: 'github' | 'url';
  normalizedUrl: string;
  hostname: string;
  owner?: string;
  repo?: string;
  branch: string | null;
  suggestedSubpath: string | null;
  displayLabel: string;
}

const HOST_REGEX = /^[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?$/;
const IPV4_REGEX = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
const CONTROL_CHAR_REGEX = /[\x00-\x1f\x7f]/;
const GITHUB_OWNER_REGEX = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const GITHUB_REPO_REGEX = /^[A-Za-z0-9._-]{1,100}$/;

const FORBIDDEN_ZIP_EXTENSIONS = new Set([
  'php',
  'phtml',
  'phar',
  'php3',
  'php4',
  'php5',
  'php7',
  'php8',
  'phps',
  'inc',
  'cgi',
  'pl',
  'py',
  'rb',
  'sh',
  'bash',
  'zsh',
  'bat',
  'cmd',
  'com',
  'exe',
  'dll',
  'so',
  'dylib',
  'msi',
  'asp',
  'aspx',
  'jsp',
  'jspx',
  'cfm',
]);

const FORBIDDEN_ZIP_FILENAMES = new Set([
  '.htaccess',
  '.htpasswd',
  '.user.ini',
  'php.ini',
  '.env',
  'web.config',
]);

const PREFERRED_DOCROOT_NAMES: Record<string, number> = {
  dist: 1,
  build: 2,
  out: 3,
  public: 4,
  site: 5,
  docs: 6,
  www: 7,
  web: 8,
  _site: 9,
};

export const DEFAULT_MAX_HTML_BYTES = 2 * 1024 * 1024; // 2 MB
export const DEFAULT_MAX_ZIP_BYTES = 50 * 1024 * 1024; // 50 MB
export const DEFAULT_MAX_ZIP_UNCOMPRESSED_BYTES = 150 * 1024 * 1024; // 150 MB
export const DEFAULT_MAX_ZIP_SINGLE_FILE_BYTES = 15 * 1024 * 1024; // 15 MB
export const DEFAULT_MAX_ZIP_FILES = 5000;
export const ZIP_STAGE_CHUNK_BYTES = Math.floor(1.5 * 1024 * 1024); // 1.5 MB raw (~2 MB base64)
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

  if (
    unbracketed === '::1' ||
    unbracketed === '::' ||
    unbracketed.startsWith('fc') ||
    unbracketed.startsWith('fd') ||
    unbracketed.startsWith('fe80:') ||
    unbracketed.startsWith('::ffff:')
  ) {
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

export function parseAliasesInput(
  rawAliases: string,
  primaryHost: string
): {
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

export function normalizeZipDocroot(
  rawDocroot: string
): { ok: true; normalized: string } | { ok: false; error: string } {
  const trimmed = rawDocroot.trim();
  if (trimmed === '' || trimmed === '/' || trimmed === '.') {
    return { ok: true, normalized: '' };
  }

  if (trimmed.length > 512 || CONTROL_CHAR_REGEX.test(trimmed)) {
    return {
      ok: false,
      error: 'Document root exceeds maximum length or contains invalid control characters.',
    };
  }

  if (trimmed.includes('\\')) {
    return { ok: false, error: 'Document root must use forward slashes (/) only.' };
  }

  if (/^[a-zA-Z]:/.test(trimmed)) {
    return { ok: false, error: 'Document root must not contain a drive letter prefix.' };
  }

  const stripped = trimmed.replace(/^\/+|\/+$/g, '');
  if (stripped === '' || stripped === '.') {
    return { ok: true, normalized: '' };
  }

  const segments = stripped.split('/');
  const clean: string[] = [];
  for (const segment of segments) {
    if (segment === '' || segment === '.' || segment === '..') {
      return {
        ok: false,
        error: 'Document root must not contain empty or path-traversal segments.',
      };
    }
    if (segment.startsWith('.')) {
      return {
        ok: false,
        error: 'Document root cannot point to hidden dotfiles or dot-directories.',
      };
    }
    if (segment === '__MACOSX') {
      return {
        ok: false,
        error: 'Document root cannot point to __MACOSX metadata.',
      };
    }
    clean.push(segment);
  }

  return { ok: true, normalized: clean.join('/') };
}

export function parseGitHubOrZipUrl(
  rawUrl: string,
  branchOverride = '',
  blockedHosts: string[] = []
): ParsedRemoteZipUrl | { ok: false; error: string } {
  let trimmed = rawUrl.trim();
  if (!trimmed) {
    return { ok: false, error: 'Enter a GitHub repository URL or direct HTTPS .zip URL.' };
  }

  if (CONTROL_CHAR_REGEX.test(trimmed)) {
    return { ok: false, error: 'Archive URL contains invalid control characters.' };
  }

  const hashIdx = trimmed.indexOf('#');
  if (hashIdx !== -1) {
    trimmed = trimmed.slice(0, hashIdx).trim();
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: 'Enter a valid HTTPS URL (e.g. https://github.com/owner/repo).' };
  }

  if (parsed.protocol !== 'https:') {
    return { ok: false, error: 'Only secure HTTPS URLs (https://) are allowed for remote ZIP archives.' };
  }

  if (parsed.username || parsed.password) {
    return { ok: false, error: 'Remote archive URL must not contain embedded credentials.' };
  }

  const port = parsed.port ? Number(parsed.port) : 443;
  if (port !== 443) {
    return { ok: false, error: 'Only standard HTTPS port 443 is allowed for remote ZIP archives.' };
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
      error: 'Remote archive URL cannot point to localhost, private LAN, or metadata IP ranges.',
    };
  }

  const blockedSet = new Set(blockedHosts.map((h) => h.trim().toLowerCase()).filter(Boolean));
  if (blockedSet.has(hostname)) {
    return {
      ok: false,
      error: `Remote archive host "${hostname}" cannot point back to a managed hostname.`,
    };
  }

  const cleanBranch = branchOverride.trim();
  if (
    cleanBranch &&
    (CONTROL_CHAR_REGEX.test(cleanBranch) ||
      cleanBranch.includes('..') ||
      cleanBranch.includes('\\') ||
      cleanBranch.length > 180)
  ) {
    return { ok: false, error: 'Invalid GitHub branch or tag name.' };
  }

  if (hostname === 'codeload.github.com') {
    const segs = parsed.pathname.split('/').filter(Boolean);
    const label = segs.length >= 2 ? `${segs[0]}/${segs[1]}` : hostname;
    return {
      ok: true,
      sourceType: 'github',
      normalizedUrl: trimmed,
      hostname,
      branch: cleanBranch || null,
      suggestedSubpath: null,
      displayLabel: label,
    };
  }

  if (hostname === 'github.com' || hostname === 'www.github.com') {
    const segments = parsed.pathname.split('/').filter(Boolean);
    if (segments.length < 2) {
      return {
        ok: false,
        error: 'GitHub URL must include owner and repository (e.g. https://github.com/owner/repo).',
      };
    }

    const owner = segments[0];
    let repo = segments[1];
    if (repo.toLowerCase().endsWith('.git')) {
      repo = repo.slice(0, -4);
    }

    if (
      !GITHUB_OWNER_REGEX.test(owner) ||
      !GITHUB_REPO_REGEX.test(repo) ||
      repo === '.' ||
      repo === '..'
    ) {
      return { ok: false, error: 'Invalid GitHub owner or repository name.' };
    }

    const repoBase = `https://github.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;

    if (segments.length >= 3 && (segments[2] === 'archive' || segments[2] === 'releases')) {
      if (segments[2] === 'releases' && !parsed.pathname.toLowerCase().endsWith('.zip')) {
        return {
          ok: false,
          error: 'GitHub release URL must point directly to a .zip asset (e.g. .../releases/download/v1.0.0/site.zip).',
        };
      }
      return {
        ok: true,
        sourceType: 'github',
        normalizedUrl: trimmed,
        hostname: 'github.com',
        owner,
        repo,
        branch: cleanBranch || null,
        suggestedSubpath: null,
        displayLabel: `${owner}/${repo}`,
      };
    }

    if (segments.length === 2) {
      const normalizedUrl = cleanBranch
        ? `${repoBase}/tree/${cleanBranch.split('/').map(encodeURIComponent).join('/')}`
        : repoBase;
      return {
        ok: true,
        sourceType: 'github',
        normalizedUrl,
        hostname: 'github.com',
        owner,
        repo,
        branch: cleanBranch || null,
        suggestedSubpath: null,
        displayLabel: cleanBranch ? `${owner}/${repo}@${cleanBranch}` : `${owner}/${repo}`,
      };
    }

    if (segments[2] === 'tree' && segments.length >= 4) {
      let urlRef: string;
      try {
        urlRef = decodeURIComponent(segments[3]);
      } catch {
        urlRef = segments[3];
      }
      const effectiveRef = cleanBranch || urlRef;
      if (
        !effectiveRef ||
        CONTROL_CHAR_REGEX.test(effectiveRef) ||
        effectiveRef.includes('..') ||
        effectiveRef.includes('\\')
      ) {
        return { ok: false, error: 'Invalid GitHub branch or tag in /tree/ URL.' };
      }

      let suggestedSubpath: string | null = null;
      if (segments.length > 4) {
        const decodedParts = segments.slice(4).map((s) => {
          try {
            return decodeURIComponent(s);
          } catch {
            return s;
          }
        });
        const docCheck = normalizeZipDocroot(decodedParts.join('/'));
        if (!docCheck.ok) {
          return { ok: false, error: docCheck.error };
        }
        suggestedSubpath = docCheck.normalized || null;
      }

      const encodedRef = effectiveRef.split('/').map(encodeURIComponent).join('/');
      const encodedSub = suggestedSubpath
        ? `/${suggestedSubpath.split('/').map(encodeURIComponent).join('/')}`
        : '';

      return {
        ok: true,
        sourceType: 'github',
        normalizedUrl: `${repoBase}/tree/${encodedRef}${encodedSub}`,
        hostname: 'github.com',
        owner,
        repo,
        branch: effectiveRef,
        suggestedSubpath,
        displayLabel: suggestedSubpath
          ? `${owner}/${repo}@${effectiveRef}/${suggestedSubpath}`
          : `${owner}/${repo}@${effectiveRef}`,
      };
    }

    return {
      ok: false,
      error:
        'Unsupported GitHub URL format. Use a repo root (github.com/owner/repo), /tree/<branch>[/<folder>], or a release .zip URL.',
    };
  }

  return {
    ok: true,
    sourceType: 'url',
    normalizedUrl: trimmed,
    hostname,
    branch: null,
    suggestedSubpath: null,
    displayLabel: `${hostname}${parsed.pathname}`,
  };
}

function isExecutableOrForbiddenZipFilename(fileName: string): boolean {
  const lower = fileName.toLowerCase();
  if (FORBIDDEN_ZIP_FILENAMES.has(lower) || lower.startsWith('.env.')) {
    return true;
  }

  const parts = lower.split('.');
  if (parts.length < 2) {
    return false;
  }

  const lastExt = parts[parts.length - 1];
  if (FORBIDDEN_ZIP_EXTENSIONS.has(lastExt)) {
    return true;
  }

  // Block Apache double-extension execution tricks like shell.php.jpg
  for (let i = 1; i < parts.length - 1; i++) {
    const ext = parts[i];
    if (ext === 'php' || ext === 'phtml' || ext === 'phar' || /^php[3-8]$/.test(ext)) {
      return true;
    }
  }

  return false;
}

const PAPIHOST_FORM_FILE_REGEX = /^([a-z0-9][a-z0-9_-]{0,63})\.json$/;

function isPapiHostFormsDirSegments(segments: string[]): boolean {
  const count = segments.length;
  if (count === 0) return false;
  if (segments[count - 1] === '.papihost') {
    return !segments.slice(0, -1).some((s) => s.startsWith('.'));
  }
  if (count >= 2 && segments[count - 2] === '.papihost' && segments[count - 1] === 'forms') {
    return !segments.slice(0, -2).some((s) => s.startsWith('.'));
  }
  return false;
}

function matchPapiHostFormEntry(segments: string[]): { id: string; docroot: string } | null {
  const count = segments.length;
  if (count < 3) return null;
  if (segments[count - 3] !== '.papihost' || segments[count - 2] !== 'forms') return null;
  const prefix = segments.slice(0, -3);
  if (prefix.some((s) => s.startsWith('.'))) return null;
  const leaf = segments[count - 1] ?? '';
  const match = PAPIHOST_FORM_FILE_REGEX.exec(leaf);
  if (!match) return null;
  return {
    id: match[1],
    docroot: prefix.join('/'),
  };
}

function preferredDocrootRank(folderPath: string): number {
  if (folderPath === '') return 0;
  const parts = folderPath.split('/');
  const leaf = (parts[parts.length - 1] ?? '').toLowerCase();
  return PREFERRED_DOCROOT_NAMES[leaf] ?? 50;
}

export function buildZipFolderTree(
  entries: ZipTreeEntryInput[],
  options?: {
    suggestedSubpath?: string | null;
    maxFiles?: number;
    maxSingleFileBytes?: number;
    maxUncompressedBytes?: number;
  }
): ZipFolderTreeSummary {
  const maxFiles = options?.maxFiles ?? DEFAULT_MAX_ZIP_FILES;
  const maxSingleFileBytes = options?.maxSingleFileBytes ?? DEFAULT_MAX_ZIP_SINGLE_FILE_BYTES;
  const maxUncompressedBytes =
    options?.maxUncompressedBytes ?? DEFAULT_MAX_ZIP_UNCOMPRESSED_BYTES;

  const errors: string[] = [];
  let normalizedSuggestedSub: string | null = null;
  if (options?.suggestedSubpath) {
    const check = normalizeZipDocroot(options.suggestedSubpath);
    if (check.ok && check.normalized) {
      normalizedSuggestedSub = check.normalized;
    }
  }

  const foldersMap = new Map<string, ZipFolderNode>();
  foldersMap.set('', {
    path: '',
    name: '/ (Archive Root)',
    depth: 0,
    direct_files: 0,
    total_files: 0,
    total_bytes: 0,
    has_index_html: false,
    sample_files: [],
  });

  const ensureFolders = (dirSegments: string[]) => {
    let prefix = '';
    for (let i = 0; i < dirSegments.length; i++) {
      const seg = dirSegments[i];
      prefix = prefix === '' ? seg : `${prefix}/${seg}`;
      if (!foldersMap.has(prefix)) {
        foldersMap.set(prefix, {
          path: prefix,
          name: seg,
          depth: i + 1,
          direct_files: 0,
          total_files: 0,
          total_bytes: 0,
          has_index_html: false,
          sample_files: [],
        });
      }
    }
  };

  const topLevelDirs = new Set<string>();
  const skippedExecutables: string[] = [];
  const detectedForms: ZipDetectedForm[] = [];
  let skippedDotfilesCount = 0;
  let skippedMacosCount = 0;
  let servableFiles = 0;
  let servableBytes = 0;
  let totalUncompressedBytes = 0;

  if (entries.length > maxFiles * 2) {
    errors.push(`Archive contains too many entries (${entries.length}; limit ${maxFiles} files).`);
  }

  for (const entry of entries) {
    const rawPath = entry.path ?? '';
    if (!rawPath) continue;

    if (
      CONTROL_CHAR_REGEX.test(rawPath) ||
      rawPath.includes('\\') ||
      rawPath.startsWith('/') ||
      /^[a-zA-Z]:/.test(rawPath)
    ) {
      errors.push(`Unsafe archive entry path rejected: "${rawPath}".`);
      break;
    }

    const isDir = Boolean(entry.dir) || rawPath.endsWith('/');
    const trimmed = rawPath.replace(/\/+$/, '');
    if (!trimmed) continue;

    const segments = trimmed.split('/');
    if (segments.some((s) => s === '' || s === '.' || s === '..')) {
      errors.push(`Path traversal entry rejected inside ZIP: "${rawPath}".`);
      break;
    }

    if (segments[0] === '__MACOSX') {
      skippedMacosCount++;
      continue;
    }

    if (isDir && isPapiHostFormsDirSegments(segments)) {
      continue;
    }

    if (!isDir) {
      const leaf = segments[segments.length - 1] ?? '';
      if (isExecutableOrForbiddenZipFilename(leaf)) {
        skippedExecutables.push(trimmed);
        continue;
      }
      const formMatch = matchPapiHostFormEntry(segments);
      if (formMatch) {
        detectedForms.push({
          id: formMatch.id,
          path: trimmed,
          docroot: formMatch.docroot,
        });
        continue;
      }
    }

    if (segments.some((s) => s.startsWith('.'))) {
      skippedDotfilesCount++;
      continue;
    }

    if (isDir) {
      topLevelDirs.add(segments[0]);
      ensureFolders(segments);
      continue;
    }

    const size = Math.max(0, Number(entry.size ?? 0));
    if (size > maxSingleFileBytes) {
      errors.push(
        `Entry "${trimmed}" exceeds the single-file limit (${Math.round(maxSingleFileBytes / (1024 * 1024))} MB).`
      );
      break;
    }

    totalUncompressedBytes += size;
    if (totalUncompressedBytes > maxUncompressedBytes) {
      errors.push(
        `Archive uncompressed size exceeds the ${Math.round(maxUncompressedBytes / (1024 * 1024))} MB safety limit.`
      );
      break;
    }

    const fileName = segments[segments.length - 1] ?? '';
    if (isExecutableOrForbiddenZipFilename(fileName)) {
      skippedExecutables.push(trimmed);
      continue;
    }

    servableFiles++;
    if (servableFiles > maxFiles) {
      errors.push(`Archive exceeds the maximum limit of ${maxFiles} static files.`);
      break;
    }

    servableBytes += size;
    const dirSegments = segments.slice(0, -1);
    if (dirSegments.length > 0) {
      topLevelDirs.add(dirSegments[0]);
    }
    ensureFolders(dirSegments);

    const directFolder = dirSegments.join('/');
    const directNode = foldersMap.get(directFolder)!;
    const lowerFile = fileName.toLowerCase();
    if (lowerFile === 'index.html' || lowerFile === 'index.htm') {
      directNode.has_index_html = true;
    }
    directNode.direct_files++;
    if (directNode.sample_files.length < 5) {
      directNode.sample_files.push(fileName);
    }

    const rootNode = foldersMap.get('')!;
    rootNode.total_files++;
    rootNode.total_bytes += size;

    let prefix = '';
    for (const seg of dirSegments) {
      prefix = prefix === '' ? seg : `${prefix}/${seg}`;
      const node = foldersMap.get(prefix)!;
      node.total_files++;
      node.total_bytes += size;
    }
  }

  const folderList = Array.from(foldersMap.values()).sort((a, b) => {
    if (a.depth !== b.depth) return a.depth - b.depth;
    return a.path.localeCompare(b.path);
  });

  let matchedSubpathFolder: string | null = null;
  if (normalizedSuggestedSub) {
    const exact = foldersMap.get(normalizedSuggestedSub);
    if (exact && exact.total_files > 0) {
      matchedSubpathFolder = normalizedSuggestedSub;
    } else if (topLevelDirs.size === 1 && (foldersMap.get('')?.direct_files ?? 0) === 0) {
      const wrapper = Array.from(topLevelDirs)[0];
      const wrapped = `${wrapper}/${normalizedSuggestedSub}`;
      const wrappedNode = foldersMap.get(wrapped);
      if (wrappedNode && wrappedNode.total_files > 0) {
        matchedSubpathFolder = wrapped;
      }
    }
  }

  const candidateNodes = folderList
    .filter((f) => f.has_index_html)
    .sort((a, b) => {
      if (matchedSubpathFolder !== null) {
        if (a.path === matchedSubpathFolder && b.path !== matchedSubpathFolder) return -1;
        if (b.path === matchedSubpathFolder && a.path !== matchedSubpathFolder) return 1;
      }
      const aRank = preferredDocrootRank(a.path);
      const bRank = preferredDocrootRank(b.path);
      if (aRank !== bRank) return aRank - bRank;
      if (a.depth !== b.depth) return a.depth - b.depth;
      return a.path.localeCompare(b.path);
    });

  let suggestedDocroot = '';
  if (matchedSubpathFolder !== null) {
    suggestedDocroot = matchedSubpathFolder;
  } else if (candidateNodes.length > 0) {
    suggestedDocroot = candidateNodes[0].path;
  } else if (topLevelDirs.size === 1 && (foldersMap.get('')?.direct_files ?? 0) === 0) {
    suggestedDocroot = Array.from(topLevelDirs)[0] ?? '';
  }

  const warnings: string[] = [];
  if (skippedExecutables.length > 0) {
    warnings.push(
      `Skipped ${skippedExecutables.length} executable or server-config file(s) (static files only): ${skippedExecutables
        .slice(0, 5)
        .join(', ')}${skippedExecutables.length > 5 ? ' ...' : ''}`
    );
  }
  if (skippedDotfilesCount > 0) {
    warnings.push(`Skipped ${skippedDotfilesCount} hidden dotfile/dot-directory entry(ies).`);
  }
  if (skippedMacosCount > 0) {
    warnings.push(`Ignored ${skippedMacosCount} macOS __MACOSX metadata entry(ies).`);
  }
  if (errors.length === 0 && servableFiles === 0) {
    warnings.push('No servable static files were found in this archive.');
  }

  detectedForms.sort((a, b) => {
    const docCmp = a.docroot.localeCompare(b.docroot);
    return docCmp !== 0 ? docCmp : a.id.localeCompare(b.id);
  });

  return {
    ok: errors.length === 0,
    errors,
    total_entries: entries.length,
    servable_files: servableFiles,
    servable_bytes: servableBytes,
    total_uncompressed_bytes: totalUncompressedBytes,
    folders: folderList,
    candidate_docroots: candidateNodes.map((f) => f.path),
    suggested_docroot: suggestedDocroot,
    warnings,
    skipped_executables: skippedExecutables.slice(0, 25),
    skipped_executables_count: skippedExecutables.length,
    skipped_dotfiles_count: skippedDotfilesCount,
    skipped_macos_count: skippedMacosCount,
    detected_forms: detectedForms,
    detected_forms_count: detectedForms.length,
  };
}

export function utf8ByteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}

const PLUGIN_SLUG_REGEX = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;
const PLUGIN_SEMVER_REGEX = /^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?$/;

export function validateDomainForm(
  input: DomainFormInput,
  options?: {
    maxHtmlBytes?: number;
    requireHtml?: boolean;
    requireZipArchive?: boolean;
    hasZipArchive?: boolean;
    requirePluginSlug?: boolean;
  }
): DomainValidationResult {
  const maxHtmlBytes = options?.maxHtmlBytes ?? DEFAULT_MAX_HTML_BYTES;
  const requireHtml = options?.requireHtml ?? false;
  const requireZipArchive = options?.requireZipArchive ?? false;
  const hasZipArchive = options?.hasZipArchive ?? false;
  const requirePluginSlug = options?.requirePluginSlug ?? true;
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
  let normalizedZipDocroot = '';
  let normalizedPluginSlug = '';
  let normalizedPluginMountPrefix = '/api';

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
  } else if (input.mode === 'proxy') {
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
  } else if (input.mode === 'zip_site') {
    const docCheck = normalizeZipDocroot(input.zipDocroot ?? '');
    if (!docCheck.ok) {
      errors.push(docCheck.error);
    } else {
      normalizedZipDocroot = docCheck.normalized;
    }

    if (requireZipArchive && !hasZipArchive) {
      errors.push('Upload a .zip archive or fetch one from a GitHub repo / direct HTTPS URL first.');
    }
  } else if (input.mode === 'plugin_site') {
    normalizedPluginSlug = (input.pluginSlug ?? '').trim().toLowerCase();
    if (requirePluginSlug && !normalizedPluginSlug) {
      errors.push('Select or enter a Site App plugin slug (e.g. "site-app-starter").');
    } else if (normalizedPluginSlug && !PLUGIN_SLUG_REGEX.test(normalizedPluginSlug)) {
      errors.push('Plugin slug must be lowercase alphanumeric with hyphens (2-64 chars).');
    }

    const version = (input.pluginVersion ?? '').trim();
    if (version && !PLUGIN_SEMVER_REGEX.test(version)) {
      errors.push('Pinned plugin version must follow SemVer (e.g. "1.0.0").');
    }

    const mountCheck = normalizeSiteMountPrefix(input.pluginMountPrefix ?? '/api');
    if (!mountCheck.ok) {
      errors.push(mountCheck.error);
    } else {
      normalizedPluginMountPrefix = mountCheck.normalized;
    }

    if (
      input.pluginIsolatedStorage &&
      input.pluginIsolatedStorage !== 'per_domain' &&
      input.pluginIsolatedStorage !== 'shared'
    ) {
      errors.push('Isolated storage mode must be "per_domain" or "shared".');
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
    normalizedZipDocroot,
    normalizedPluginSlug,
    normalizedPluginMountPrefix,
    htmlByteLength,
  };
}

export function filterDomainsList<
  T extends {
    host: string;
    aliases: string[];
    mode: ManagedDomainMode;
    proxy_target_url?: string | null;
    zip_docroot?: string | null;
    zip_source_url?: string | null;
    plugin_slug?: string | null;
    plugin_version?: string | null;
    notes?: string;
  }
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
      (d.zip_docroot ?? '').toLowerCase().includes(q) ||
      (d.zip_source_url ?? '').toLowerCase().includes(q) ||
      (d.plugin_slug ?? '').toLowerCase().includes(q) ||
      (d.plugin_version ?? '').toLowerCase().includes(q) ||
      (d.notes ?? '').toLowerCase().includes(q)
    );
  });
}
