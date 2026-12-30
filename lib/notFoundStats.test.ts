import assert from 'node:assert/strict';
import test from 'node:test';
import {
  formatBytes,
  formatNotFoundTimestamp,
  getSuggestedNotFoundAction,
  isLegacyAgentNotFoundError,
  parseNotFoundStats,
} from './notFoundStats';

test('parseNotFoundStats normalizes PHP notfound.stats payload cleanly', () => {
  const parsed = parseNotFoundStats({
    ok: true,
    server_time_utc: '2026-12-30T11:15:00+00:00',
    enabled: true,
    read_only: false,
    spool_bytes: 2048,
    spool_max_bytes: 1048576,
    spool_capped: false,
    max_paths: 500,
    retention_days: 30,
    burst_threshold: 10,
    last_compacted_at: '2026-12-30T11:05:00+00:00',
    totals: {
      all_hits: 42,
      seo_hits: 14,
      probe_hits: 23,
      noise_hits: 3,
      unknown_hits: 2,
      seo_paths: 2,
      probe_paths: 4,
      noise_paths: 1,
      unknown_paths: 1,
      unique_paths: 8,
    },
    tracked_hosts: ['applh.com', 'docs.applh.com'],
    burst_alerts: [
      {
        ip_hash: 'a1b2c3d4e5f6',
        probe_hits: 19,
        last_seen: '2026-12-30T11:03:00+00:00',
        sample_path: '/wp-login.php',
        host: 'applh.com',
      },
    ],
    top_referers: [
      { referer: 'https://applh.com/pricing', hits: 9 },
      { referer: 'https://google.com/', hits: 5 },
    ],
    matched_paths: 2,
    paths: [
      {
        host: 'applh.com',
        path: '/old-pricing',
        category: 'seo',
        hit_count: 9,
        unique_sources: 6,
        first_seen: '2026-12-28T09:00:00+00:00',
        last_seen: '2026-12-30T11:00:00+00:00',
        sample_referer: 'https://applh.com/pricing',
        sample_ua: 'Mozilla/5.0 (compatible; Googlebot/2.1)',
        crawler_hit: true,
      },
      {
        host: 'applh.com',
        path: '/.env',
        category: 'probe',
        hit_count: 19,
        unique_sources: 2,
        first_seen: '2026-12-30T10:00:00+00:00',
        last_seen: '2026-12-30T11:03:00+00:00',
        sample_referer: null,
        sample_ua: 'python-requests/2.31',
        crawler_hit: false,
      },
    ],
  });

  assert.ok(parsed);
  assert.equal(parsed.enabled, true);
  assert.equal(parsed.spoolBytes, 2048);
  assert.equal(parsed.spoolMaxBytes, 1048576);
  assert.equal(parsed.totals.seoHits, 14);
  assert.equal(parsed.totals.probeHits, 23);
  assert.equal(parsed.totals.uniquePaths, 8);
  assert.deepEqual(parsed.trackedHosts, ['applh.com', 'docs.applh.com']);
  assert.equal(parsed.burstAlerts.length, 1);
  assert.equal(parsed.burstAlerts[0].ipHash, 'a1b2c3d4e5f6');
  assert.equal(parsed.topReferers.length, 2);
  assert.equal(parsed.paths.length, 2);
  assert.equal(parsed.paths[0].crawlerHit, true);
  assert.equal(parsed.paths[1].category, 'probe');
});

test('parseNotFoundStats returns null on non-object input and handles empty defaults', () => {
  assert.equal(parseNotFoundStats(null), null);
  assert.equal(parseNotFoundStats('invalid'), null);
  const minimal = parseNotFoundStats({});
  assert.ok(minimal);
  assert.equal(minimal.totals.allHits, 0);
  assert.equal(minimal.paths.length, 0);
  assert.equal(minimal.spoolMaxBytes, 1048576);
});

test('formatBytes, formatNotFoundTimestamp, getSuggestedNotFoundAction, and legacy detection behave predictably', () => {
  assert.equal(formatBytes(0), '0 B');
  assert.equal(formatBytes(512), '512 B');
  assert.equal(formatBytes(2048), '2.0 KB');
  assert.equal(formatBytes(1048576), '1.00 MB');

  assert.equal(formatNotFoundTimestamp(null), '—');
  assert.equal(formatNotFoundTimestamp('2026-12-30T11:05:00+00:00'), '2026-12-30 11:05:00 UTC');

  const seoAction = getSuggestedNotFoundAction({
    host: 'applh.com',
    path: '/old-page',
    category: 'seo',
    hitCount: 5,
    uniqueSources: 4,
    firstSeen: null,
    lastSeen: null,
    sampleReferer: 'https://applh.com/',
    sampleUa: null,
    crawlerHit: false,
  });
  assert.equal(seoAction.tone, 'emerald');
  assert.match(seoAction.label, /301 redirect/i);

  const probeAction = getSuggestedNotFoundAction({
    host: 'applh.com',
    path: '/wp-login.php',
    category: 'probe',
    hitCount: 18,
    uniqueSources: 1,
    firstSeen: null,
    lastSeen: null,
    sampleReferer: null,
    sampleUa: null,
    crawlerHit: false,
  });
  assert.equal(probeAction.tone, 'rose');
  assert.match(probeAction.label, /WAF/i);

  assert.equal(isLegacyAgentNotFoundError('Unknown action: notfound.stats'), true);
  assert.equal(isLegacyAgentNotFoundError('Unknown tool: papihost_notfound_compact'), true);
  assert.equal(isLegacyAgentNotFoundError('Network timeout'), false);
});
