import assert from 'node:assert/strict';
import test from 'node:test';
import {
  computeIntervalDrift,
  deriveHeartbeatUrl,
  formatIntervalDuration,
  formatRelativeAge,
  formatUtcTimestamp,
  isLegacyAgentHeartbeatError,
  parseHeartbeatStats,
} from './heartbeatStats';

test('parseHeartbeatStats normalizes valid remote payload and drops malformed runs', () => {
  const parsed = parseHeartbeatStats({
    ok: true,
    server_time_utc: '2026-12-30T10:17:05+00:00',
    enabled: true,
    read_only: false,
    cooldown_sec: 60,
    cooldown_remaining_sec: 12,
    schedules_limit: 10,
    total_runs: 3,
    success_count: 2,
    error_count: 1,
    success_rate_pct: 66.67,
    last_run_at: '2026-12-30T10:17:05+00:00',
    last_ok: true,
    last_duration_ms: 84,
    seconds_since_last_run: 48,
    periodicity: {
      sample_intervals: 2,
      avg_interval_sec: 3690.5,
      min_interval_sec: 3600,
      max_interval_sec: 3781,
      median_interval_sec: 3690.5,
    },
    retained_runs: 2,
    recent_runs: [
      {
        ts: '2026-12-30T10:17:05+00:00',
        unix_ts: 1798625825,
        interval_sec: 3781,
        ok: true,
        duration_ms: 84,
        source: 'public_heartbeat',
        tasks: {
          schedules: { ok: true, processed: 2, duration_ms: 40 },
          plugin_cron: { ok: true, dispatched: 1, duration_ms: 15 },
          cache_gc: { ok: true, expired_deleted: 4, lru_deleted: 0, duration_ms: 20 },
        },
      },
      { bad: 'missing ts' },
    ],
  });

  assert.ok(parsed);
  assert.equal(parsed.total_runs, 3);
  assert.equal(parsed.success_rate_pct, 66.67);
  assert.equal(parsed.periodicity.median_interval_sec, 3690.5);
  assert.equal(parsed.recent_runs.length, 1);
  assert.equal(parsed.recent_runs[0].tasks.schedules.processed, 2);
  assert.equal(parseHeartbeatStats(null), null);
  assert.equal(parseHeartbeatStats([]), null);
});

test('deriveHeartbeatUrl normalizes host URLs cleanly', () => {
  assert.equal(deriveHeartbeatUrl('https://applh.com'), 'https://applh.com/_heartbeat');
  assert.equal(deriveHeartbeatUrl('https://applh.com/'), 'https://applh.com/_heartbeat');
  assert.equal(deriveHeartbeatUrl('https://applh.com/mcp'), 'https://applh.com/_heartbeat');
  assert.equal(deriveHeartbeatUrl('https://applh.com/api/health'), 'https://applh.com/_heartbeat');
  assert.equal(
    deriveHeartbeatUrl('https://applh.com/sub/index.php'),
    'https://applh.com/sub/_heartbeat'
  );
});

test('formatIntervalDuration and formatRelativeAge handle seconds, minutes, hours, and nulls', () => {
  assert.equal(formatIntervalDuration(null), '—');
  assert.equal(formatIntervalDuration(45), '45s');
  assert.equal(formatIntervalDuration(125), '2m 05s');
  assert.equal(formatIntervalDuration(3600), '1h 00m');
  assert.equal(formatIntervalDuration(3785), '1h 03m');

  assert.equal(formatRelativeAge(null), 'Never');
  assert.equal(formatRelativeAge(2), 'Just now');
  assert.equal(formatRelativeAge(42), '42s ago');
  assert.equal(formatRelativeAge(600), '10m ago');
  assert.equal(formatRelativeAge(7500), '2h 5m ago');
});

test('computeIntervalDrift classifies on-time, warn, and late intervals against target cadence', () => {
  assert.equal(computeIntervalDrift(null, 3600), null);

  const onTime = computeIntervalDrift(3645, 3600);
  assert.ok(onTime);
  assert.equal(onTime.severity, 'ok');
  assert.equal(onTime.label, '+45s');

  const warn = computeIntervalDrift(4200, 3600);
  assert.ok(warn);
  assert.equal(warn.severity, 'warn');
  assert.equal(warn.label, '+10m');

  const late = computeIntervalDrift(7200, 3600);
  assert.ok(late);
  assert.equal(late.severity, 'late');
  assert.equal(late.label, '+1h 00m');
});

test('formatUtcTimestamp and isLegacyAgentHeartbeatError behave predictably', () => {
  assert.equal(formatUtcTimestamp('2026-12-30T10:17:05+00:00'), '2026-12-30 10:17:05 UTC');
  assert.equal(formatUtcTimestamp(null), '—');
  assert.equal(isLegacyAgentHeartbeatError('Unknown action: heartbeat.stats'), true);
  assert.equal(isLegacyAgentHeartbeatError('Network timeout'), false);
});
