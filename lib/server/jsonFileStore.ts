import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

/**
 * Confinement-checked atomic JSON file helper for server-side state stored in DATA_DIR.
 * Writes to a sibling temporary file with mode 0600 and atomically renames over the target
 * so concurrent readers never observe partial or truncated JSON.
 */
export function resolveConfinedDataFile(baseDir: string, fileName: string): string {
  const cleanName = path.basename(fileName);
  if (!cleanName || cleanName !== fileName || cleanName.includes('..') || cleanName.includes('\0')) {
    throw new Error(`Invalid data file name: ${fileName}`);
  }
  const resolvedBase = path.resolve(baseDir);
  if (!fs.existsSync(resolvedBase)) {
    fs.mkdirSync(resolvedBase, { recursive: true, mode: 0o700 });
  }
  const resolvedTarget = path.resolve(resolvedBase, cleanName);
  if (!resolvedTarget.startsWith(resolvedBase + path.sep)) {
    throw new Error('Resolved data file escapes DATA_DIR.');
  }
  return resolvedTarget;
}

export function readJsonFile<T>(
  baseDir: string,
  fileName: string,
  fallback: () => T,
  validate?: (parsed: unknown) => T
): T {
  const filePath = resolveConfinedDataFile(baseDir, fileName);
  if (!fs.existsSync(filePath)) {
    return fallback();
  }
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed: unknown = JSON.parse(raw);
    return validate ? validate(parsed) : (parsed as T);
  } catch {
    return fallback();
  }
}

export function writeJsonFileAtomic(baseDir: string, fileName: string, data: unknown): void {
  const targetPath = resolveConfinedDataFile(baseDir, fileName);
  const dir = path.dirname(targetPath);
  const tmpPath = path.join(dir, `.${path.basename(targetPath)}.${crypto.randomBytes(6).toString('hex')}.tmp`);
  const serialized = JSON.stringify(data, null, 2);

  try {
    fs.writeFileSync(tmpPath, serialized, { mode: 0o600, encoding: 'utf8' });
    fs.renameSync(tmpPath, targetPath);
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) {
        fs.unlinkSync(tmpPath);
      }
    } catch {
      // Best-effort cleanup of orphaned temp file
    }
    throw err;
  }
}
