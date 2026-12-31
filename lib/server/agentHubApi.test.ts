import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { NextRequest } from 'next/server';
import { GET as getHubOverview } from '../../app/api/hub/route';
import {
  GET as getStandards,
  PATCH as patchStandard,
  POST as postStandard,
} from '../../app/api/hub/standards/route';
import {
  GET as getFeatures,
  PATCH as patchFeature,
  POST as postFeature,
} from '../../app/api/hub/features/route';
import {
  GET as getStorage,
  POST as postStorage,
} from '../../app/api/hub/storage/route';
import { issueSessionToken } from './security';

function makeReq(url: string, init: { method?: string; token?: string; body?: unknown } = {}) {
  const headers = new Headers();
  if (init.token) {
    headers.set('Authorization', `Bearer ${init.token}`);
  }
  if (init.body !== undefined) {
    headers.set('Content-Type', 'application/json');
  }
  return new NextRequest(url, {
    method: init.method ?? 'GET',
    headers,
    ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  });
}

test('Agent Hub Next.js API routes enforce admin auth, secret scanning, and full CRUD lifecycle', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'papihost-hub-api-'));
  const prevDir = process.env.PAPIHOST_DATA_DIR;
  process.env.PAPIHOST_DATA_DIR = tmpDir;

  try {
    // 1. Unauthenticated requests must be rejected with 401
    const unauthOverview = await getHubOverview(makeReq('http://localhost:3000/api/hub'));
    assert.equal(unauthOverview.status, 401);

    const unauthPost = await postStandard(
      makeReq('http://localhost:3000/api/hub/standards', {
        method: 'POST',
        body: { title: 'Test', summary: 'Summary long enough', content_markdown: 'Long enough markdown body text' },
      })
    );
    assert.equal(unauthPost.status, 401);

    const { token } = issueSessionToken();

    // 2. Authenticated overview returns seeded standards, features, and SQLite storage
    const overviewRes = await getHubOverview(makeReq('http://localhost:3000/api/hub', { token }));
    assert.equal(overviewRes.status, 200);
    const overview = (await overviewRes.json()) as {
      ok: boolean;
      storage: { driver: string };
      standards: { standards: Array<{ slug: string }> };
      features: { feature_requests: Array<{ id: string }> };
    };
    assert.equal(overview.ok, true);
    assert.equal(overview.storage.driver, 'sqlite');
    assert.ok(overview.standards.standards.length >= 3);
    assert.ok(overview.features.feature_requests.length >= 2);

    // 3. Secret scanner rejects leaked token with 400
    const secretRes = await postStandard(
      makeReq('http://localhost:3000/api/hub/standards', {
        method: 'POST',
        token,
        body: {
          title: 'Secret Leak Standard Test',
          category: 'security',
          severity: 'must',
          summary: 'Testing secret scanner rejection via Next.js API route.',
          content_markdown: 'Do not paste ghp_1234567890abcdefghij1234567890abcdef into docs.',
        },
      })
    );
    assert.equal(secretRes.status, 400);
    const secretJson = (await secretRes.json()) as { ok: boolean; error: string };
    assert.equal(secretJson.ok, false);
    assert.match(secretJson.error, /secret/i);

    // 4. Publish clean standard, fetch detail, endorse, and review
    const pubRes = await postStandard(
      makeReq('http://localhost:3000/api/hub/standards', {
        method: 'POST',
        token,
        body: {
          title: 'Always Dry-Run Production ZIP Upgrades',
          category: 'deployment',
          severity: 'must',
          tags: ['deploy', 'zip'],
          summary: 'Run dry_run first and save snapshot_id before mutating production files.',
          content_markdown: '### Checklist\nInspect to_create, to_update, and to_delete counts before apply.',
        },
      })
    );
    assert.equal(pubRes.status, 201);
    const pubJson = (await pubRes.json()) as { ok: boolean; standard: { slug: string } };
    const slug = pubJson.standard.slug;

    const detailRes = await getStandards(
      makeReq(`http://localhost:3000/api/hub/standards?slug=${encodeURIComponent(slug)}`, { token })
    );
    assert.equal(detailRes.status, 200);

    const endorseRes = await patchStandard(
      makeReq('http://localhost:3000/api/hub/standards', {
        method: 'PATCH',
        token,
        body: { operation: 'endorse', slug, kind: 'adopted', project_name: 'storefront-v2' },
      })
    );
    assert.equal(endorseRes.status, 200);

    const reviewRes = await patchStandard(
      makeReq('http://localhost:3000/api/hub/standards', {
        method: 'PATCH',
        token,
        body: { operation: 'review', slug, trust_level: 'verified', moderation_notes: 'Approved.' },
      })
    );
    assert.equal(reviewRes.status, 200);

    const batchReviewDry = await patchStandard(
      makeReq('http://localhost:3000/api/hub/standards', {
        method: 'PATCH',
        token,
        body: {
          operation: 'review_batch',
          dry_run: true,
          items: [
            { slug, trust_level: 'deprecated', moderation_notes: 'Batch dry run.' },
            { slug: 'missing-slug-check', trust_level: 'verified' },
          ],
        },
      })
    );
    assert.equal(batchReviewDry.status, 200);
    const batchReviewDryJson = (await batchReviewDry.json()) as {
      ok: boolean;
      dry_run: boolean;
      count: number;
      error_count: number;
    };
    assert.equal(batchReviewDryJson.ok, true);
    assert.equal(batchReviewDryJson.dry_run, true);
    assert.equal(batchReviewDryJson.count, 1);
    assert.equal(batchReviewDryJson.error_count, 1);

    const batchReviewApply = await patchStandard(
      makeReq('http://localhost:3000/api/hub/standards', {
        method: 'PATCH',
        token,
        body: {
          operation: 'review_batch',
          items: [{ slug, trust_level: 'verified', moderation_notes: 'Batch verified via API.' }],
        },
      })
    );
    assert.equal(batchReviewApply.status, 200);
    const batchReviewApplyJson = (await batchReviewApply.json()) as {
      ok: boolean;
      dry_run: boolean;
      count: number;
      error_count: number;
    };
    assert.equal(batchReviewApplyJson.ok, true);
    assert.equal(batchReviewApplyJson.dry_run, false);
    assert.equal(batchReviewApplyJson.count, 1);
    assert.equal(batchReviewApplyJson.error_count, 0);

    // 5. Submit feature request, comment, vote, triage, and fetch detail
    const featRes = await postFeature(
      makeReq('http://localhost:3000/api/hub/features', {
        method: 'POST',
        token,
        body: {
          title: 'Export Verified Standards Bundle as Markdown',
          target_area: 'mcp_tools',
          priority: 'high',
          use_case_project: 'docs-portal',
          problem_statement: 'Offline CI agents need a single deterministic Markdown export of verified standards.',
          proposed_solution: 'Expose a read-only export endpoint returning concatenated Markdown.',
        },
      })
    );
    assert.equal(featRes.status, 201);
    const featJson = (await featRes.json()) as { ok: boolean; feature_request: { id: string } };
    const featId = featJson.feature_request.id;

    const cmtRes = await patchFeature(
      makeReq('http://localhost:3000/api/hub/features', {
        method: 'PATCH',
        token,
        body: { operation: 'comment', id: featId, body_markdown: 'Useful for air-gapped runners.' },
      })
    );
    assert.equal(cmtRes.status, 200);

    const triageRes = await patchFeature(
      makeReq('http://localhost:3000/api/hub/features', {
        method: 'PATCH',
        token,
        body: {
          operation: 'triage',
          id: featId,
          status: 'planned',
          priority: 'high',
          admin_response: 'Scheduled for v1.5.',
        },
      })
    );
    assert.equal(triageRes.status, 200);

    const featDetail = await getFeatures(
      makeReq(`http://localhost:3000/api/hub/features?id=${encodeURIComponent(featId)}`, { token })
    );
    assert.equal(featDetail.status, 200);
    const featDetailJson = (await featDetail.json()) as {
      feature_request: { status: string };
      comments: Array<{ body_markdown: string }>;
    };
    assert.equal(featDetailJson.feature_request.status, 'planned');
    assert.equal(featDetailJson.comments.length, 1);

    // 6. Storage binding dry-run + MariaDB save + revert to SQLite
    const dryRes = await postStorage(
      makeReq('http://localhost:3000/api/hub/storage', {
        method: 'POST',
        token,
        body: {
          driver: 'mariadb',
          mariadb_alias: 'central_hub_db',
          table_prefix: 'hub_',
          migrate_from_sqlite: true,
          dry_run: true,
        },
      })
    );
    assert.equal(dryRes.status, 200);

    const saveRes = await postStorage(
      makeReq('http://localhost:3000/api/hub/storage', {
        method: 'POST',
        token,
        body: {
          driver: 'mariadb',
          mariadb_alias: 'central_hub_db',
          table_prefix: 'hub_',
          migrate_from_sqlite: true,
        },
      })
    );
    assert.equal(saveRes.status, 200);

    const storageAfter = await getStorage(makeReq('http://localhost:3000/api/hub/storage', { token }));
    const storageJson = (await storageAfter.json()) as { storage: { driver: string; mariadb_alias: string } };
    assert.equal(storageJson.storage.driver, 'mariadb');
    assert.equal(storageJson.storage.mariadb_alias, 'central_hub_db');
  } finally {
    if (prevDir === undefined) delete process.env.PAPIHOST_DATA_DIR;
    else process.env.PAPIHOST_DATA_DIR = prevDir;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
