import test from 'node:test';
import assert from 'node:assert/strict';
import {
  arrayBufferToBase64,
  base64ToUint8Array,
  buildUploadVirtualPath,
  classifyWorkspaceFile,
  countWorkspaceMediaCategories,
  filterWorkspaceEntries,
  formatMediaDuration,
  isPdfBytes,
  normalizeTargetFolder,
  validateUploadFile,
} from './workspaceMedia';

test('classifyWorkspaceFile detects images, videos, audio, PDFs, text, and unknown binary files', () => {
  assert.deepEqual(classifyWorkspaceFile('gallery/hero.png'), {
    kind: 'image',
    mimeType: 'image/png',
    extension: 'png',
    label: 'PNG Image',
    isPlayable: false,
    isPreviewable: true,
  });

  assert.equal(classifyWorkspaceFile('clips/demo.MP4').kind, 'video');
  assert.equal(classifyWorkspaceFile('clips/demo.MP4').mimeType, 'video/mp4');
  assert.equal(classifyWorkspaceFile('clips/demo.MP4').isPlayable, true);

  assert.equal(classifyWorkspaceFile('tracks/podcast.mp3').kind, 'audio');
  assert.equal(classifyWorkspaceFile('tracks/podcast.mp3').isPlayable, true);

  assert.equal(classifyWorkspaceFile('docs/deck.pdf').kind, 'pdf');
  assert.equal(classifyWorkspaceFile('docs/deck.pdf').mimeType, 'application/pdf');
  assert.equal(classifyWorkspaceFile('docs/deck.pdf').isPreviewable, true);

  assert.equal(classifyWorkspaceFile('notes/readme.md').kind, 'text');
  assert.equal(classifyWorkspaceFile('notes/readme.md').isPreviewable, false);

  assert.equal(classifyWorkspaceFile('assets/vector.svg').kind, 'image');
  assert.equal(classifyWorkspaceFile('archives/data.bin').kind, 'binary');
});

test('normalizeTargetFolder and buildUploadVirtualPath block traversal and normalize slashes', () => {
  assert.equal(normalizeTargetFolder('/media//videos/'), 'media/videos');
  assert.equal(normalizeTargetFolder('../secret/../../docs\\2026'), 'secret/docs/2026');
  assert.equal(buildUploadVirtualPath('media/images', 'sunset.webp'), 'media/images/sunset.webp');
  assert.equal(buildUploadVirtualPath('', '../photo.jpg'), 'photo.jpg');
  assert.equal(buildUploadVirtualPath('docs', 'report\x00.pdf'), 'docs/report.pdf');
});

test('validateUploadFile enforces single-file size and remaining quota limits', () => {
  assert.deepEqual(validateUploadFile({ name: 'clip.mp4', size: 1024 }, 5 * 1024 * 1024, 10_000), {
    ok: true,
  });

  const tooLarge = validateUploadFile({ name: 'huge.mp4', size: 30 * 1024 * 1024 }, 25 * 1024 * 1024);
  assert.equal(tooLarge.ok, false);
  if (!tooLarge.ok) {
    assert.match(tooLarge.error, /25 MB/);
  }

  const overQuota = validateUploadFile({ name: 'deck.pdf', size: 2048 }, 5 * 1024 * 1024, 1024);
  assert.equal(overQuota.ok, false);
  if (!overQuota.ok) {
    assert.match(overQuota.error, /quota/i);
  }
});

test('isPdfBytes verifies PDF magic header to prevent MIME spoofing', () => {
  const validPdf = new TextEncoder().encode('%PDF-1.7\n1 0 obj');
  const htmlSpoof = new TextEncoder().encode('<html><script>alert(1)</script></html>');
  assert.equal(isPdfBytes(validPdf), true);
  assert.equal(isPdfBytes(htmlSpoof), false);
});

test('arrayBufferToBase64 and base64ToUint8Array round-trip binary payloads across chunk boundaries', () => {
  const original = new Uint8Array(70_000);
  for (let i = 0; i < original.length; i++) {
    original[i] = i % 256;
  }
  const b64 = arrayBufferToBase64(original.buffer);
  const decoded = base64ToUint8Array(b64);
  assert.equal(decoded.length, original.length);
  assert.equal(decoded[0], 0);
  assert.equal(decoded[69_999], 69_999 % 256);
});

test('filterWorkspaceEntries and countWorkspaceMediaCategories group multimedia files accurately', () => {
  const entries = [
    { path: 'media/banner.jpg', size: 120_000 },
    { path: 'media/trailer.mp4', size: 3_400_000 },
    { path: 'media/intro.mp3', size: 800_000 },
    { path: 'docs/brochure.pdf', size: 420_000 },
    { path: 'notes/plan.md', size: 1_200 },
    { path: 'raw/dump.bin', size: 500 },
  ];

  const counts = countWorkspaceMediaCategories(entries);
  assert.deepEqual(counts, {
    all: 6,
    image: 1,
    video: 1,
    audio: 1,
    pdf: 1,
    text: 1,
  });

  assert.equal(filterWorkspaceEntries(entries, { category: 'video' }).length, 1);
  assert.equal(filterWorkspaceEntries(entries, { search: 'brochure' })[0]?.path, 'docs/brochure.pdf');
  assert.equal(filterWorkspaceEntries(entries, { category: 'image', search: 'trailer' }).length, 0);
});

test('formatMediaDuration formats seconds cleanly for short and hour-long media', () => {
  assert.equal(formatMediaDuration(0), '0:00');
  assert.equal(formatMediaDuration(65), '1:05');
  assert.equal(formatMediaDuration(3661), '1:01:01');
  assert.equal(formatMediaDuration(Number.NaN), '0:00');
});
