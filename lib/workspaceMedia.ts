export type MediaKind = 'image' | 'video' | 'audio' | 'pdf' | 'text' | 'binary';

export type MediaFilterCategory = 'all' | 'image' | 'video' | 'audio' | 'pdf' | 'text';

export interface WorkspaceMediaMeta {
  kind: MediaKind;
  mimeType: string;
  extension: string;
  label: string;
  isPlayable: boolean;
  isPreviewable: boolean;
}

export interface WorkspaceVfsEntryLike {
  path: string;
  size: number;
  compressed_size?: number;
  mtime?: string | null;
  crc?: string;
}

export const DEFAULT_MAX_WORKSPACE_FILE_BYTES = 25 * 1024 * 1024; // 25 MB
export const DEFAULT_MAX_IMPORT_ZIP_BYTES = 50 * 1024 * 1024; // 50 MB

const EXTENSION_MAP: Record<string, { kind: MediaKind; mimeType: string; label: string }> = {
  // Images
  png: { kind: 'image', mimeType: 'image/png', label: 'PNG Image' },
  jpg: { kind: 'image', mimeType: 'image/jpeg', label: 'JPEG Image' },
  jpeg: { kind: 'image', mimeType: 'image/jpeg', label: 'JPEG Image' },
  webp: { kind: 'image', mimeType: 'image/webp', label: 'WebP Image' },
  gif: { kind: 'image', mimeType: 'image/gif', label: 'GIF Image' },
  avif: { kind: 'image', mimeType: 'image/avif', label: 'AVIF Image' },
  bmp: { kind: 'image', mimeType: 'image/bmp', label: 'Bitmap Image' },
  ico: { kind: 'image', mimeType: 'image/x-icon', label: 'Icon' },
  svg: { kind: 'image', mimeType: 'image/svg+xml', label: 'SVG Graphic' },

  // Videos
  mp4: { kind: 'video', mimeType: 'video/mp4', label: 'MP4 Video' },
  m4v: { kind: 'video', mimeType: 'video/mp4', label: 'M4V Video' },
  webm: { kind: 'video', mimeType: 'video/webm', label: 'WebM Video' },
  mov: { kind: 'video', mimeType: 'video/quicktime', label: 'QuickTime Video' },
  ogv: { kind: 'video', mimeType: 'video/ogg', label: 'Ogg Video' },

  // Audio
  mp3: { kind: 'audio', mimeType: 'audio/mpeg', label: 'MP3 Audio' },
  wav: { kind: 'audio', mimeType: 'audio/wav', label: 'WAV Audio' },
  ogg: { kind: 'audio', mimeType: 'audio/ogg', label: 'Ogg Audio' },
  m4a: { kind: 'audio', mimeType: 'audio/mp4', label: 'M4A Audio' },
  aac: { kind: 'audio', mimeType: 'audio/aac', label: 'AAC Audio' },
  flac: { kind: 'audio', mimeType: 'audio/flac', label: 'FLAC Audio' },
  opus: { kind: 'audio', mimeType: 'audio/opus', label: 'Opus Audio' },

  // PDF
  pdf: { kind: 'pdf', mimeType: 'application/pdf', label: 'PDF Document' },

  // Text & Code
  txt: { kind: 'text', mimeType: 'text/plain', label: 'Text' },
  md: { kind: 'text', mimeType: 'text/markdown', label: 'Markdown' },
  markdown: { kind: 'text', mimeType: 'text/markdown', label: 'Markdown' },
  json: { kind: 'text', mimeType: 'application/json', label: 'JSON' },
  csv: { kind: 'text', mimeType: 'text/csv', label: 'CSV' },
  tsv: { kind: 'text', mimeType: 'text/tab-separated-values', label: 'TSV' },
  xml: { kind: 'text', mimeType: 'application/xml', label: 'XML' },
  html: { kind: 'text', mimeType: 'text/html', label: 'HTML' },
  htm: { kind: 'text', mimeType: 'text/html', label: 'HTML' },
  css: { kind: 'text', mimeType: 'text/css', label: 'CSS' },
  js: { kind: 'text', mimeType: 'text/javascript', label: 'JavaScript' },
  mjs: { kind: 'text', mimeType: 'text/javascript', label: 'JavaScript' },
  ts: { kind: 'text', mimeType: 'text/typescript', label: 'TypeScript' },
  tsx: { kind: 'text', mimeType: 'text/typescript', label: 'TSX' },
  jsx: { kind: 'text', mimeType: 'text/javascript', label: 'JSX' },
  php: { kind: 'text', mimeType: 'text/plain', label: 'PHP' },
  sql: { kind: 'text', mimeType: 'text/plain', label: 'SQL' },
  yml: { kind: 'text', mimeType: 'text/yaml', label: 'YAML' },
  yaml: { kind: 'text', mimeType: 'text/yaml', label: 'YAML' },
  ini: { kind: 'text', mimeType: 'text/plain', label: 'Config' },
  env: { kind: 'text', mimeType: 'text/plain', label: 'Env' },
  sh: { kind: 'text', mimeType: 'text/plain', label: 'Shell' },
  log: { kind: 'text', mimeType: 'text/plain', label: 'Log' },
  htaccess: { kind: 'text', mimeType: 'text/plain', label: 'Apache Config' },
};

export function extractFileExtension(filePath: string): string {
  const normalized = filePath.replace(/\\/g, '/').trim();
  const base = normalized.split('/').pop() || '';
  if (!base) return '';
  if (base.startsWith('.') && base.indexOf('.', 1) === -1) {
    return base.slice(1).toLowerCase();
  }
  const dotIdx = base.lastIndexOf('.');
  if (dotIdx <= 0 || dotIdx === base.length - 1) return '';
  return base.slice(dotIdx + 1).toLowerCase();
}

export function extractFileName(filePath: string): string {
  const normalized = filePath.replace(/\\/g, '/').trim();
  const parts = normalized.split('/').filter(Boolean);
  return parts[parts.length - 1] || normalized;
}

export function classifyWorkspaceFile(filePath: string): WorkspaceMediaMeta {
  const ext = extractFileExtension(filePath);
  const found = ext ? EXTENSION_MAP[ext] : undefined;
  if (found) {
    const isPlayable = found.kind === 'video' || found.kind === 'audio';
    const isPreviewable =
      found.kind === 'image' ||
      found.kind === 'video' ||
      found.kind === 'audio' ||
      found.kind === 'pdf';
    return {
      kind: found.kind,
      mimeType: found.mimeType,
      extension: ext,
      label: found.label,
      isPlayable,
      isPreviewable,
    };
  }

  return {
    kind: 'binary',
    mimeType: 'application/octet-stream',
    extension: ext,
    label: ext ? ext.toUpperCase() : 'Binary File',
    isPlayable: false,
    isPreviewable: false,
  };
}

export function normalizeTargetFolder(rawFolder: string): string {
  const cleaned = rawFolder
    .replace(/[\x00-\x1f\x7f]/g, '')
    .replace(/\\/g, '/')
    .trim();

  if (!cleaned) return '';

  const segments = cleaned
    .split('/')
    .map((s) => s.trim())
    .filter((s) => s.length > 0 && s !== '.' && s !== '..');

  return segments.join('/');
}

export function sanitizeVirtualFileName(rawName: string): string {
  const base = rawName
    .replace(/[\x00-\x1f\x7f]/g, '')
    .replace(/\\/g, '/')
    .split('/')
    .pop() || '';

  const safe = base.trim().replace(/^(\.\.|[./])+/, '').replace(/\/+/g, '_');
  return safe.slice(0, 180) || 'uploaded-file';
}

export function buildUploadVirtualPath(folder: string, filename: string): string {
  const cleanFolder = normalizeTargetFolder(folder);
  const cleanFile = sanitizeVirtualFileName(filename);
  const combined = cleanFolder ? `${cleanFolder}/${cleanFile}` : cleanFile;
  if (combined.length <= 240) return combined;

  const ext = extractFileExtension(cleanFile);
  const suffix = ext ? `.${ext}` : '';
  const maxBase = Math.max(12, 240 - (cleanFolder ? cleanFolder.length + 1 : 0) - suffix.length);
  const baseNoExt = ext ? cleanFile.slice(0, -(ext.length + 1)) : cleanFile;
  const shortened = `${baseNoExt.slice(0, maxBase)}${suffix}`;
  return cleanFolder ? `${cleanFolder}/${shortened}` : shortened;
}

export function validateUploadFile(
  file: { name: string; size: number },
  maxSingleFileBytes: number = DEFAULT_MAX_WORKSPACE_FILE_BYTES,
  remainingQuotaBytes?: number
): { ok: true } | { ok: false; error: string } {
  const trimmedName = (file.name || '').trim();
  if (!trimmedName) {
    return { ok: false, error: 'File name cannot be empty.' };
  }
  if (file.size < 0) {
    return { ok: false, error: 'Invalid file size.' };
  }
  if (file.size > maxSingleFileBytes) {
    const limitMb = (maxSingleFileBytes / (1024 * 1024)).toFixed(1).replace(/\.0$/, '');
    return {
      ok: false,
      error: `"${trimmedName}" exceeds the single-file limit (${limitMb} MB).`,
    };
  }
  if (typeof remainingQuotaBytes === 'number' && remainingQuotaBytes >= 0 && file.size > remainingQuotaBytes) {
    return {
      ok: false,
      error: `"${trimmedName}" exceeds the remaining workspace storage quota.`,
    };
  }
  return { ok: true };
}

export function isPdfBytes(bytes: Uint8Array): boolean {
  if (bytes.length < 5) return false;
  // Standard PDF header starts with "%PDF-" (0x25 0x50 0x44 0x46 0x2D), allowing small leading whitespace
  const limit = Math.min(bytes.length - 5, 16);
  for (let i = 0; i <= limit; i++) {
    if (
      bytes[i] === 0x25 &&
      bytes[i + 1] === 0x50 &&
      bytes[i + 2] === 0x44 &&
      bytes[i + 3] === 0x46 &&
      bytes[i + 4] === 0x2d
    ) {
      return true;
    }
  }
  return false;
}

export function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000; // 32 KB chunks prevent call stack overflow
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    parts.push(String.fromCharCode(...chunk));
  }
  return btoa(parts.join(''));
}

export function base64ToUint8Array(base64: string): Uint8Array {
  const cleaned = base64.replace(/\s+/g, '');
  const binary = atob(cleaned);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function base64ToBlob(base64: string, mimeType: string): Blob {
  const bytes = base64ToUint8Array(base64);
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return new Blob([copy.buffer], { type: mimeType || 'application/octet-stream' });
}

export function filterWorkspaceEntries<T extends WorkspaceVfsEntryLike>(
  entries: T[],
  options: { search?: string; category?: MediaFilterCategory }
): T[] {
  const needle = (options.search || '').trim().toLowerCase();
  const category = options.category || 'all';

  return entries.filter((entry) => {
    if (needle && !entry.path.toLowerCase().includes(needle)) {
      return false;
    }
    if (category === 'all') return true;
    const meta = classifyWorkspaceFile(entry.path);
    return meta.kind === category;
  });
}

export function countWorkspaceMediaCategories(
  entries: WorkspaceVfsEntryLike[]
): Record<MediaFilterCategory, number> {
  const counts: Record<MediaFilterCategory, number> = {
    all: entries.length,
    image: 0,
    video: 0,
    audio: 0,
    pdf: 0,
    text: 0,
  };
  for (const entry of entries) {
    const { kind } = classifyWorkspaceFile(entry.path);
    if (kind !== 'binary') {
      counts[kind] += 1;
    }
  }
  return counts;
}

export function formatMediaDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const total = Math.floor(seconds);
  const hrs = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${mins}:${String(secs).padStart(2, '0')}`;
}
