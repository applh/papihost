import { NextResponse } from 'next/server';
import { jsonError, withAdminRoute } from '@/lib/server/apiMiddleware';
import {
  getHubOnboardingBundle,
  getHubStorageStatus,
  listHubStandardTags,
  searchHubFeatures,
  searchHubStandards,
} from '@/lib/server/agentHubStore';
import { listMariaDbOverview } from '@/lib/server/mariadbStore';
import { callPhpAgent } from '@/lib/server/phpClient';

export const runtime = 'nodejs';

export const GET = withAdminRoute(async (req) => {
  const hostId = req.nextUrl.searchParams.get('hostId')?.trim() || undefined;
  const query = req.nextUrl.searchParams.get('query')?.trim() || undefined;
  const category = req.nextUrl.searchParams.get('category')?.trim() || undefined;
  const trustLevel = req.nextUrl.searchParams.get('trust_level')?.trim() || 'all';
  const featureStatus = req.nextUrl.searchParams.get('feature_status')?.trim() || 'all';
  const featureArea = req.nextUrl.searchParams.get('feature_area')?.trim() || 'all';

  const mariaDb = listMariaDbOverview({ hostId });
  const availableMariaDbAliases = mariaDb.databases.map((db) => ({
    alias: db.alias,
    label: db.label,
    database: db.database,
    allowWrites: db.allowWrites,
    host: db.host,
    port: db.port,
  }));

  if (hostId) {
    const [storageRes, standardsRes, featuresRes, tagsRes] = await Promise.all([
      callPhpAgent(hostId, 'hub.storage.status', {}, 'console-admin'),
      callPhpAgent(
        hostId,
        'hub.kb.search',
        { query, category, trust_level: trustLevel, include_community: true, limit: 100 },
        'console-admin'
      ),
      callPhpAgent(
        hostId,
        'hub.features.search',
        { query, status: featureStatus, target_area: featureArea, limit: 100 },
        'console-admin'
      ),
      callPhpAgent(hostId, 'hub.kb.tags', {}, 'console-admin'),
    ]);

    if (!storageRes.ok || !standardsRes.ok || !featuresRes.ok) {
      return jsonError(
        storageRes.error || standardsRes.error || featuresRes.error || 'Failed to query remote PHP Agent Hub.',
        storageRes.httpStatus || 502
      );
    }

    return NextResponse.json({
      ok: true,
      source: 'php_host',
      hostId,
      storage: storageRes.data,
      standards: standardsRes.data,
      features: featuresRes.data,
      tags: tagsRes.ok ? tagsRes.data : { categories: {}, tags: {} },
      availableMariaDbAliases,
    });
  }

  const storage = getHubStorageStatus();
  const standards = searchHubStandards({
    query,
    category,
    trust_level: trustLevel,
    include_community: true,
    limit: 100,
  });
  const features = searchHubFeatures({
    query,
    status: featureStatus,
    target_area: featureArea,
    limit: 100,
  });
  const tags = listHubStandardTags();
  const onboarding = getHubOnboardingBundle({ tier: 'root_admin', actor: 'console-admin' });

  return NextResponse.json({
    ok: true,
    source: 'control_plane',
    hostId: null,
    storage,
    standards,
    features,
    tags,
    onboardingCount: onboarding.count,
    availableMariaDbAliases,
  });
});
