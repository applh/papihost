export type NotFoundCategory = 'seo' | 'probe' | 'noise' | 'unknown';

export interface NotFoundPathItem {
  host: string;
  path: string;
  category: NotFoundCategory;
  hitCount: number;
  uniqueSources: number;
  firstSeen: string | null;
  lastSeen: string | null;
  sampleReferer: string | null;
  sampleUa: string | null;
  crawlerHit: boolean;
}

export interface NotFoundBurstAlert {
  ipHash: string;
  probeHits: number;
  lastSeen: string | null;
  samplePath: string;
  host: string;
}

export interface NotFoundRefererSummary {
  referer: string;
  hits: number;
}

export interface NotFoundTotals {
  allHits: number;
  seoHits: number;
  probeHits: number;
  noiseHits: number;
  unknownHits: number;
  seoPaths: number;
  probePaths: number;
  noisePaths: number;
  unknownPaths: number;
  uniquePaths: number;
}

export interface NotFoundStatsData {
  serverTimeUtc: string | null;
  enabled: boolean;
  readOnly: boolean;
  spoolBytes: number;
  spoolMaxBytes: number;
  spoolCapped: boolean;
  maxPaths: number;
  retentionDays: number;
  burstThreshold: number;
  lastCompactedAt: string | null;
  totals: NotFoundTotals;
  trackedHosts: string[];
  burstAlerts: NotFoundBurstAlert[];
  topReferers: NotFoundRefererSummary[];
  matchedPaths: number;
  paths: NotFoundPathItem[];
}

export interface SuggestedNotFoundAction {
  label: string;
  tone: 'emerald' | 'rose' | 'amber' | 'slate';
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asNonNegInt(value: unknown, fallback = 0): number {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return Math.max(0, Math.round(value));
  }
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return Math.max(0, Math.round(parsed));
  }
  return fallback;
}

function asIsoString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

function asCategory(value: unknown): NotFoundCategory {
  if (value === 'seo' || value === 'probe' || value === 'noise' || value === 'unknown') {
    return value;
  }
  return 'unknown';
}

export function parseNotFoundStats(raw: unknown): NotFoundStatsData | null {
  const root = asRecord(raw);
  if (!root) return null;

  const totalsRaw = asRecord(root.totals) ?? {};
  const pathsRaw = Array.isArray(root.paths) ? root.paths : [];
  const alertsRaw = Array.isArray(root.burst_alerts) ? root.burst_alerts : [];
  const referersRaw = Array.isArray(root.top_referers) ? root.top_referers : [];
  const hostsRaw = Array.isArray(root.tracked_hosts) ? root.tracked_hosts : [];

  const paths: NotFoundPathItem[] = [];
  for (const item of pathsRaw) {
    const rec = asRecord(item);
    if (!rec) continue;
    paths.push({
      host: typeof rec.host === 'string' && rec.host.trim() ? rec.host.trim() : 'unknown',
      path: typeof rec.path === 'string' && rec.path.trim() ? rec.path.trim() : '/',
      category: asCategory(rec.category),
      hitCount: asNonNegInt(rec.hit_count, 0),
      uniqueSources: asNonNegInt(rec.unique_sources, 0),
      firstSeen: asIsoString(rec.first_seen),
      lastSeen: asIsoString(rec.last_seen),
      sampleReferer: asIsoString(rec.sample_referer),
      sampleUa: asIsoString(rec.sample_ua),
      crawlerHit: rec.crawler_hit === true,
    });
  }

  const burstAlerts: NotFoundBurstAlert[] = [];
  for (const item of alertsRaw) {
    const rec = asRecord(item);
    if (!rec) continue;
    burstAlerts.push({
      ipHash: typeof rec.ip_hash === 'string' ? rec.ip_hash.trim() : '',
      probeHits: asNonNegInt(rec.probe_hits, 0),
      lastSeen: asIsoString(rec.last_seen),
      samplePath: typeof rec.sample_path === 'string' && rec.sample_path.trim() ? rec.sample_path.trim() : '/',
      host: typeof rec.host === 'string' && rec.host.trim() ? rec.host.trim() : 'unknown',
    });
  }

  const topReferers: NotFoundRefererSummary[] = [];
  for (const item of referersRaw) {
    const rec = asRecord(item);
    if (!rec) continue;
    const referer = asIsoString(rec.referer);
    if (!referer) continue;
    topReferers.push({
      referer,
      hits: asNonNegInt(rec.hits, 0),
    });
  }

  const trackedHosts = hostsRaw
    .filter((h): h is string => typeof h === 'string' && h.trim().length > 0)
    .map((h) => h.trim());

  return {
    serverTimeUtc: asIsoString(root.server_time_utc),
    enabled: root.enabled !== false,
    readOnly: root.read_only === true,
    spoolBytes: asNonNegInt(root.spool_bytes, 0),
    spoolMaxBytes: Math.max(1, asNonNegInt(root.spool_max_bytes, 1048576)),
    spoolCapped: root.spool_capped === true,
    maxPaths: asNonNegInt(root.max_paths, 500),
    retentionDays: asNonNegInt(root.retention_days, 30),
    burstThreshold: asNonNegInt(root.burst_threshold, 10),
    lastCompactedAt: asIsoString(root.last_compacted_at),
    totals: {
      allHits: asNonNegInt(totalsRaw.all_hits, 0),
      seoHits: asNonNegInt(totalsRaw.seo_hits, 0),
      probeHits: asNonNegInt(totalsRaw.probe_hits, 0),
      noiseHits: asNonNegInt(totalsRaw.noise_hits, 0),
      unknownHits: asNonNegInt(totalsRaw.unknown_hits, 0),
      seoPaths: asNonNegInt(totalsRaw.seo_paths, 0),
      probePaths: asNonNegInt(totalsRaw.probe_paths, 0),
      noisePaths: asNonNegInt(totalsRaw.noise_paths, 0),
      unknownPaths: asNonNegInt(totalsRaw.unknown_paths, 0),
      uniquePaths: asNonNegInt(totalsRaw.unique_paths, paths.length),
    },
    trackedHosts,
    burstAlerts,
    topReferers,
    matchedPaths: asNonNegInt(root.matched_paths, paths.length),
    paths,
  };
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function formatNotFoundTimestamp(iso: string | null | undefined): string {
  if (!iso) return '—';
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return iso;
  return new Date(ts).toISOString().replace('T', ' ').replace(/\.\d{3}Z$/, ' UTC');
}

export function getSuggestedNotFoundAction(item: NotFoundPathItem): SuggestedNotFoundAction {
  if (item.category === 'seo') {
    if (item.sampleReferer) {
      return { label: '301 redirect or fix link', tone: 'emerald' };
    }
    if (item.crawlerHit) {
      return { label: 'Check sitemap / 301', tone: 'emerald' };
    }
    return { label: 'Review 301 / 410', tone: 'amber' };
  }
  if (item.category === 'probe') {
    return { label: 'Block at WAF / .htaccess', tone: 'rose' };
  }
  if (item.category === 'noise') {
    return { label: 'Ignore or add asset', tone: 'slate' };
  }
  return { label: 'Monitor recurrence', tone: 'slate' };
}

export function isLegacyAgentNotFoundError(error: string | null | undefined): boolean {
  if (!error) return false;
  return /unknown action.*notfound\.(stats|compact)|unknown tool.*papihost_notfound_(stats|compact)|unsupported php agent action.*notfound\./i.test(
    error
  );
}
