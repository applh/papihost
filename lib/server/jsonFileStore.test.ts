import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import test from 'node:test';
import {
  readJsonFile,
  resolveConfinedDataFile,
  writeJsonFileAtomic,
} from './jsonFileStore';

test('writeJsonFileAtomic and readJsonFile round-trip safely with 0600 permissions', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'papihost-json-store-'));
  try {
    writeJsonFileAtomic(tmpDir, 'state.json', { ok: true, count: 42 });
    const loaded = readJsonFile<{ ok: boolean; count: number }>(
      tmpDir,
      'state.json',
      () => ({ ok: false, count: 0 })
    );
    assert.deepEqual(loaded, { ok: true, count: 42 });

    const files = fs.readdirSync(tmpDir);
    assert.deepEqual(files, ['state.json']);

    const mode = fs.statSync(path.join(tmpDir, 'state.json')).mode & 0o777;
    assert.equal(mode, 0o600);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('resolveConfinedDataFile blocks path traversal and nested filenames', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'papihost-json-store-'));
  try {
    assert.throws(() => resolveConfinedDataFile(tmpDir, '../escape.json'));
    assert.throws(() => resolveConfinedDataFile(tmpDir, 'sub/file.json'));
    assert.throws(() => resolveConfinedDataFile(tmpDir, 'bad\0name.json'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('readJsonFile falls back cleanly on missing or corrupted JSON', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'papihost-json-store-'));
  try {
    const missing = readJsonFile(tmpDir, 'missing.json', () => ['default']);
    assert.deepEqual(missing, ['default']);

    fs.writeFileSync(path.join(tmpDir, 'corrupt.json'), '{not-json', 'utf8');
    const corrupt = readJsonFile(tmpDir, 'corrupt.json', () => ['recovered']);
    assert.deepEqual(corrupt, ['recovered']);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
