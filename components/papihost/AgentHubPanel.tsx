'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowUp,
  BookMarked,
  Check,
  CheckCircle2,
  Database,
  HardDrive,
  History,
  Lightbulb,
  MessageSquare,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  Sparkles,
  ThumbsUp,
  X,
} from 'lucide-react';
import {
  HUB_FEATURE_AREAS,
  HUB_STANDARD_CATEGORIES,
  type HubFeatureArea,
  type HubFeatureComment,
  type HubFeaturePriority,
  type HubFeatureRequestRecord,
  type HubFeatureStatus,
  type HubFeatureVote,
  type HubStandardCategory,
  type HubStandardRecord,
  type HubStandardRevision,
  type HubStandardSeverity,
  type HubStorageDriver,
  type HubTrustLevel,
} from '@/lib/agentHub';
import AgentHubAutoFeedTab from './AgentHubAutoFeedTab';
import { formatShortTime, type HostItem } from './types';

type HubTab = 'standards' | 'features' | 'autofeed' | 'storage';

interface StorageStatusPayload {
  enabled: boolean;
  driver: HubStorageDriver;
  sqlite_path: string;
  mariadb_alias: string | null;
  table_prefix: string;
  fts_engine: string;
  require_approval: boolean;
  allow_collaborative_edits: boolean;
  updated_at: string | null;
  updated_by: string | null;
  storage_status_restricted?: boolean;
  counts: {
    standards_total: number;
    standards_verified: number;
    standards_community: number;
    revisions_total: number;
    features_total: number;
    features_open: number;
    feature_votes_total: number;
    feature_comments_total: number;
  };
}

interface MariaDbAliasOption {
  alias: string;
  label: string;
  database: string;
  allowWrites: boolean;
  host: string;
  port: number;
}

interface AgentHubPanelProps {
  token: string;
  activeHost: HostItem | null;
  initialTab?: string;
  onTabChange?: (tab: HubTab) => void;
}

const HUB_TABS: readonly HubTab[] = ['standards', 'features', 'autofeed', 'storage'];

function normalizeHubTab(tab?: string): HubTab {
  return tab && HUB_TABS.includes(tab as HubTab) ? (tab as HubTab) : 'standards';
}

const TRUST_COLOR: Record<HubTrustLevel, string> = {
  verified: 'text-emerald-700',
  community: 'text-amber-700',
  deprecated: 'text-slate-500',
  archived: 'text-slate-400',
};

const SEVERITY_LABEL: Record<HubStandardSeverity, string> = {
  must: 'MUST',
  should: 'SHOULD',
  tip: 'TIP',
};

const FEATURE_STATUS_LABEL: Record<HubFeatureStatus, string> = {
  submitted: 'Submitted',
  triaged: 'Triaged',
  planned: 'Planned',
  in_progress: 'In Progress',
  shipped: 'Shipped',
  declined: 'Declined',
  duplicate: 'Duplicate',
};

const FEATURE_STATUS_COLOR: Record<HubFeatureStatus, string> = {
  submitted: 'text-slate-600',
  triaged: 'text-blue-700',
  planned: 'text-indigo-700',
  in_progress: 'text-amber-700',
  shipped: 'text-emerald-700',
  declined: 'text-rose-700',
  duplicate: 'text-slate-500',
};

const PRIORITY_COLOR: Record<HubFeaturePriority, string> = {
  low: 'text-slate-500',
  medium: 'text-slate-700',
  high: 'text-amber-700',
  blocker: 'text-rose-700',
};

function renderInlineCode(text: string): React.ReactNode[] {
  const segments = text.split(/(`[^`]+`)/g);
  return segments.map((seg, idx) => {
    if (seg.startsWith('`') && seg.endsWith('`') && seg.length > 2) {
      return (
        <code
          key={idx}
          className="rounded bg-slate-100 px-1 py-0.5 font-mono text-[12px] text-slate-800"
        >
          {seg.slice(1, -1)}
        </code>
      );
    }
    return <React.Fragment key={idx}>{seg}</React.Fragment>;
  });
}

function renderMarkdownBlocks(markdown?: string | null) {
  if (!markdown || !markdown.trim()) {
    return null;
  }
  const parts = markdown.split(/(```[\s\S]*?```)/g);
  return (
    <div className="space-y-3 text-sm leading-relaxed text-slate-700">
      {parts.map((part, idx) => {
        if (part.startsWith('```') && part.endsWith('```')) {
          const inner = part.replace(/^```[^\n]*\n?/, '').replace(/```$/, '');
          return (
            <pre
              key={idx}
              className="overflow-x-auto rounded-lg border border-slate-200 bg-slate-900 p-3.5 font-mono text-xs leading-5 text-slate-100"
            >
              <code>{inner}</code>
            </pre>
          );
        }
        const trimmed = part.trim();
        if (!trimmed) return null;

        const lines = trimmed.split('\n');
        const nodes: React.ReactNode[] = [];
        let listItems: string[] = [];

        const flushList = (keySuffix: string | number) => {
          if (listItems.length === 0) return;
          nodes.push(
            <ul key={`ul-${idx}-${keySuffix}`} className="list-disc pl-5 space-y-1 text-slate-700">
              {listItems.map((item, liIdx) => (
                <li key={liIdx}>{renderInlineCode(item)}</li>
              ))}
            </ul>
          );
          listItems = [];
        };

        lines.forEach((rawLine, lineIdx) => {
          const line = rawLine.trim();
          if (!line) {
            flushList(lineIdx);
            return;
          }
          if (line.startsWith('### ')) {
            flushList(lineIdx);
            nodes.push(
              <h4 key={`h4-${idx}-${lineIdx}`} className="text-sm font-semibold text-slate-900 pt-1">
                {renderInlineCode(line.slice(4))}
              </h4>
            );
            return;
          }
          if (line.startsWith('## ')) {
            flushList(lineIdx);
            nodes.push(
              <h3 key={`h3-${idx}-${lineIdx}`} className="text-sm font-bold text-slate-900 pt-1">
                {renderInlineCode(line.slice(3))}
              </h3>
            );
            return;
          }
          if (line.startsWith('- ') || line.startsWith('* ')) {
            listItems.push(line.slice(2));
            return;
          }
          flushList(lineIdx);
          nodes.push(
            <p key={`p-${idx}-${lineIdx}`} className="break-words">
              {renderInlineCode(line)}
            </p>
          );
        });
        flushList('end');

        return (
          <div key={idx} className="space-y-2">
            {nodes}
          </div>
        );
      })}
    </div>
  );
}

export default function AgentHubPanel({
  token,
  activeHost,
  initialTab,
  onTabChange,
}: AgentHubPanelProps) {
  const [uncontrolledTab, setUncontrolledTab] = useState<HubTab>(() => normalizeHubTab(initialTab));
  const activeTab: HubTab = onTabChange ? normalizeHubTab(initialTab) : uncontrolledTab;

  const setActiveTab = useCallback(
    (next: HubTab) => {
      if (onTabChange) {
        onTabChange(next);
      } else {
        setUncontrolledTab(next);
      }
    },
    [onTabChange]
  );
  const [scopePreference, setScopePreference] = useState<'auto' | 'control_plane' | 'php_host'>('auto');
  const targetScope: 'control_plane' | 'php_host' =
    scopePreference === 'control_plane'
      ? 'control_plane'
      : activeHost?.id
        ? 'php_host'
        : 'control_plane';

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [banner, setBanner] = useState<string | null>(null);

  const [storage, setStorage] = useState<StorageStatusPayload | null>(null);
  const [mariaDbAliases, setMariaDbAliases] = useState<MariaDbAliasOption[]>([]);
  const [standards, setStandards] = useState<HubStandardRecord[]>([]);
  const [extraTrustState, setExtraTrustState] = useState<{
    key: string;
    items: HubStandardRecord[];
  } | null>(null);
  const [extraTrustRefreshTick, setExtraTrustRefreshTick] = useState(0);
  const [features, setFeatures] = useState<HubFeatureRequestRecord[]>([]);

  // Standards filters & selection
  const [stdQuery, setStdQuery] = useState('');
  const [stdCategory, setStdCategory] = useState<string>('all');
  const [stdTrust, setStdTrust] = useState<string>('all');
  const [selectedStdSlug, setSelectedStdSlug] = useState<string | null>(null);
  const [selectedStdDetail, setSelectedStdDetail] = useState<HubStandardRecord | null>(null);
  const [failedDetailSlug, setFailedDetailSlug] = useState<string | null>(null);
  const [selectedStdRevisions, setSelectedStdRevisions] = useState<HubStandardRevision[]>([]);
  const [showPublishForm, setShowPublishForm] = useState(false);
  const [checkedSlugs, setCheckedSlugs] = useState<string[]>([]);
  const [batchReviewNotes, setBatchReviewNotes] = useState('');
  const [batchReviewBusy, setBatchReviewBusy] = useState(false);

  // Publish standard form
  const [pubTitle, setPubTitle] = useState('');
  const [pubSlug, setPubSlug] = useState('');
  const [pubCategory, setPubCategory] = useState<HubStandardCategory>('architecture');
  const [pubSeverity, setPubSeverity] = useState<HubStandardSeverity>('should');
  const [pubTags, setPubTags] = useState('php8, mcp');
  const [pubProject, setPubProject] = useState('');
  const [pubSummary, setPubSummary] = useState('');
  const [pubContent, setPubContent] = useState('');
  const [pubExamples, setPubExamples] = useState('');
  const [pubAntiPatterns, setPubAntiPatterns] = useState('');
  const [pubError, setPubError] = useState<string | null>(null);
  const [pubSubmitting, setPubSubmitting] = useState(false);

  // Endorse & review standard controls
  const [endorseProject, setEndorseProject] = useState('');
  const [reviewTrust, setReviewTrust] = useState<HubTrustLevel>('verified');
  const [reviewNotes, setReviewNotes] = useState('');
  const [stdActionBusy, setStdActionBusy] = useState(false);

  // Feature filters & selection
  const [featQuery, setFeatQuery] = useState('');
  const [featStatus, setFeatStatus] = useState<string>('all');
  const [featArea, setFeatArea] = useState<string>('all');
  const [selectedFeatureId, setSelectedFeatureId] = useState<string | null>(null);
  const [selectedFeatureVotes, setSelectedFeatureVotes] = useState<HubFeatureVote[]>([]);
  const [selectedFeatureComments, setSelectedFeatureComments] = useState<HubFeatureComment[]>([]);
  const [showFeatureForm, setShowFeatureForm] = useState(false);

  // Create feature form
  const [newFeatTitle, setNewFeatTitle] = useState('');
  const [newFeatArea, setNewFeatArea] = useState<HubFeatureArea>('mcp_tools');
  const [newFeatPriority, setNewFeatPriority] = useState<HubFeaturePriority>('medium');
  const [newFeatProject, setNewFeatProject] = useState('');
  const [newFeatProblem, setNewFeatProblem] = useState('');
  const [newFeatSolution, setNewFeatSolution] = useState('');
  const [newFeatError, setNewFeatError] = useState<string | null>(null);
  const [newFeatSubmitting, setNewFeatSubmitting] = useState(false);

  // Feature vote / comment / triage state
  const [voteProject, setVoteProject] = useState('');
  const [voteNote, setVoteNote] = useState('');
  const [commentBody, setCommentBody] = useState('');
  const [triageStatus, setTriageStatus] = useState<HubFeatureStatus>('triaged');
  const [triagePriority, setTriagePriority] = useState<HubFeaturePriority>('medium');
  const [triageResponse, setTriageResponse] = useState('');
  const [triageWorkaround, setTriageWorkaround] = useState('');
  const [triageShippedVersion, setTriageShippedVersion] = useState('');
  const [featActionBusy, setFeatActionBusy] = useState(false);

  // Storage configuration state
  const [cfgDriver, setCfgDriver] = useState<HubStorageDriver>('sqlite');
  const [cfgAlias, setCfgAlias] = useState('');
  const [cfgPrefix, setCfgPrefix] = useState('hub_');
  const [cfgRequireApproval, setCfgRequireApproval] = useState(false);
  const [cfgAllowCollab, setCfgAllowCollab] = useState(true);
  const [cfgMigrate, setCfgMigrate] = useState(true);
  const [cfgBusy, setCfgBusy] = useState(false);
  const [cfgResult, setCfgResult] = useState<string | null>(null);
  const [cfgError, setCfgError] = useState<string | null>(null);

  const hostQuerySuffix =
    targetScope === 'php_host' && activeHost?.id
      ? `?hostId=${encodeURIComponent(activeHost.id)}`
      : '';
  const activeHostIdPayload =
    targetScope === 'php_host' && activeHost?.id ? { hostId: activeHost.id } : {};

  const authHeaders = useMemo(
    () => ({
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    }),
    [token]
  );

  const applyOverviewPayload = useCallback((data: Record<string, unknown>) => {
    const nextStorage = data.storage as StorageStatusPayload;
    const nextStandards =
      ((data.standards as { standards?: HubStandardRecord[] } | undefined)?.standards) || [];
    const nextFeatures =
      ((data.features as { feature_requests?: HubFeatureRequestRecord[] } | undefined)
        ?.feature_requests) || [];
    const nextAliases = (data.availableMariaDbAliases as MariaDbAliasOption[]) || [];

    setStorage(nextStorage);
    setStandards(nextStandards);
    setFeatures(nextFeatures);
    setMariaDbAliases(nextAliases);

    if (nextStorage) {
      setCfgDriver(nextStorage.driver || 'sqlite');
      setCfgAlias(nextStorage.mariadb_alias || nextAliases[0]?.alias || '');
      setCfgPrefix(nextStorage.table_prefix || 'hub_');
      setCfgRequireApproval(Boolean(nextStorage.require_approval));
      setCfgAllowCollab(nextStorage.allow_collaborative_edits !== false);
    }

    setSelectedStdSlug((curr) => {
      const nextSlug =
        curr && nextStandards.some((s) => s.slug === curr)
          ? curr
          : nextStandards[0]?.slug ?? null;
      const nextStd = nextStandards.find((s) => s.slug === nextSlug);
      if (nextStd) {
        setReviewTrust(nextStd.trust_level);
        setReviewNotes(nextStd.moderation_notes || '');
      }
      return nextSlug;
    });
    setSelectedFeatureId((curr) => {
      const nextId =
        curr && nextFeatures.some((f) => f.id === curr)
          ? curr
          : nextFeatures[0]?.id ?? null;
      const nextFeat = nextFeatures.find((f) => f.id === nextId);
      if (nextFeat) {
        setTriageStatus(nextFeat.status);
        setTriagePriority(nextFeat.priority);
        setTriageResponse(nextFeat.admin_response || '');
        setTriageWorkaround(nextFeat.workaround_standard_slug || '');
        setTriageShippedVersion(nextFeat.shipped_in_version || '');
      }
      return nextId;
    });
  }, []);

  const loadHubOverview = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/hub${hostQuerySuffix}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setError(data.error || 'Failed to load Agent Hub data.');
        return;
      }
      applyOverviewPayload(data);
      setExtraTrustRefreshTick((tick) => tick + 1);
    } catch {
      setError('Network error while contacting the Agent Hub API.');
    } finally {
      setLoading(false);
    }
  }, [applyOverviewPayload, hostQuerySuffix, token]);

  useEffect(() => {
    let cancelled = false;
    fetch(`/api/hub${hostQuerySuffix}`, {
      headers: { Authorization: `Bearer ${token}` },
    })
      .then(async (res) => ({ ok: res.ok, data: await res.json() }))
      .then(({ ok, data }) => {
        if (cancelled) return;
        if (!ok || !data.ok) {
          setError(data.error || 'Failed to load Agent Hub data.');
          setLoading(false);
          return;
        }
        setError(null);
        applyOverviewPayload(data);
        setLoading(false);
      })
      .catch(() => {
        if (cancelled) return;
        setError('Network error while contacting the Agent Hub API.');
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [applyOverviewPayload, hostQuerySuffix, token]);

  // Fetch community/deprecated/archived standards on demand so moderation queues are never truncated past 100 items
  const extraTrustKey =
    stdTrust === 'community' || stdTrust === 'deprecated' || stdTrust === 'archived'
      ? `${targetScope}:${activeHost?.id ?? ''}:${stdTrust}:${extraTrustRefreshTick}`
      : null;

  useEffect(() => {
    if (!extraTrustKey) {
      return;
    }
    let cancelled = false;
    const qs = new URLSearchParams({ trust_level: stdTrust });
    if (targetScope === 'php_host' && activeHost?.id) {
      qs.set('hostId', activeHost.id);
    }
    fetch(`/api/hub/standards?${qs.toString()}`, {
      headers: { Authorization: `Bearer ${token}` },
    })
      .then((r) => r.json())
      .then((data) => {
        if (cancelled) return;
        const items = data.ok && Array.isArray(data.standards)
          ? (data.standards as HubStandardRecord[])
          : [];
        setExtraTrustState({ key: extraTrustKey, items });
        if (stdTrust === 'community' && items.length > 0) {
          setSelectedStdSlug((curr) =>
            curr && items.some((s) => s.slug === curr) ? curr : items[0].slug
          );
        }
      })
      .catch(() => {
        if (!cancelled) setExtraTrustState({ key: extraTrustKey, items: [] });
      });
    return () => {
      cancelled = true;
    };
  }, [extraTrustKey, stdTrust, targetScope, activeHost?.id, token]);

  const extraTrustLoading = Boolean(extraTrustKey && extraTrustState?.key !== extraTrustKey);

  const activeStandardsPool = useMemo(
    () =>
      extraTrustKey && extraTrustState?.key === extraTrustKey
        ? extraTrustState.items
        : extraTrustKey
          ? []
          : standards,
    [extraTrustKey, extraTrustState, standards]
  );

  // Load full standard content & revisions when selection changes
  const selectedStandardSummary = useMemo(
    () => activeStandardsPool.find((s) => s.slug === selectedStdSlug) ?? null,
    [activeStandardsPool, selectedStdSlug]
  );

  const selectedStandard = useMemo(() => {
    if (selectedStdDetail && selectedStdDetail.slug === selectedStdSlug) {
      return selectedStdDetail;
    }
    return selectedStandardSummary;
  }, [selectedStdDetail, selectedStdSlug, selectedStandardSummary]);

  const selectedStdDetailLoading = Boolean(
    selectedStdSlug &&
      selectedStdDetail?.slug !== selectedStdSlug &&
      failedDetailSlug !== selectedStdSlug &&
      !selectedStandardSummary?.content_markdown
  );

  useEffect(() => {
    if (!selectedStdSlug) {
      return;
    }
    let cancelled = false;
    const qs = new URLSearchParams({ slug: selectedStdSlug });
    if (targetScope === 'php_host' && activeHost?.id) {
      qs.set('hostId', activeHost.id);
    }
    fetch(`/api/hub/standards?${qs.toString()}`, {
      headers: { Authorization: `Bearer ${token}` },
    })
      .then((r) => r.json())
      .then((data) => {
        if (cancelled) return;
        if (!data.ok) {
          setFailedDetailSlug(selectedStdSlug);
          return;
        }
        if (Array.isArray(data.revisions)) {
          setSelectedStdRevisions(data.revisions as HubStandardRevision[]);
        }
        const std = data.standard as HubStandardRecord | undefined;
        if (std) {
          setSelectedStdDetail(std);
          setFailedDetailSlug(null);
          setReviewTrust(std.trust_level);
          setReviewNotes(std.moderation_notes || '');
        }
      })
      .catch(() => {
        if (!cancelled) setFailedDetailSlug(selectedStdSlug);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedStdSlug, targetScope, activeHost?.id, token]);

  // Load feature votes & comments when selection changes
  const selectedFeature = useMemo(
    () => features.find((f) => f.id === selectedFeatureId) ?? null,
    [features, selectedFeatureId]
  );

  useEffect(() => {
    if (!selectedFeatureId) {
      return;
    }
    let cancelled = false;
    const qs = new URLSearchParams({ id: selectedFeatureId });
    if (targetScope === 'php_host' && activeHost?.id) {
      qs.set('hostId', activeHost.id);
    }
    fetch(`/api/hub/features?${qs.toString()}`, {
      headers: { Authorization: `Bearer ${token}` },
    })
      .then((r) => r.json())
      .then((data) => {
        if (cancelled || !data.ok) return;
        setSelectedFeatureVotes((data.votes as HubFeatureVote[]) || []);
        setSelectedFeatureComments((data.comments as HubFeatureComment[]) || []);
        const feat = data.feature_request as HubFeatureRequestRecord | undefined;
        if (feat) {
          setTriageStatus(feat.status);
          setTriagePriority(feat.priority);
          setTriageResponse(feat.admin_response || '');
          setTriageWorkaround(feat.workaround_standard_slug || '');
          setTriageShippedVersion(feat.shipped_in_version || '');
        }
      })
      .catch(() => {
        // Ignore transient detail fetch failure
      });
    return () => {
      cancelled = true;
    };
  }, [selectedFeatureId, targetScope, activeHost?.id, token]);

  const filteredStandards = useMemo(() => {
    const q = stdQuery.trim().toLowerCase();
    return activeStandardsPool.filter((s) => {
      if (stdCategory !== 'all' && s.category !== stdCategory) return false;
      if (stdTrust !== 'all' && s.trust_level !== stdTrust) return false;
      if (q) {
        const hay = `${s.title} ${s.slug} ${s.summary} ${(s.tags || []).join(' ')} ${s.author_project || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [activeStandardsPool, stdQuery, stdCategory, stdTrust]);

  const filteredFeatures = useMemo(() => {
    const q = featQuery.trim().toLowerCase();
    const openSet = new Set<HubFeatureStatus>(['submitted', 'triaged', 'planned', 'in_progress']);
    return features.filter((f) => {
      if (featStatus === 'open' && !openSet.has(f.status)) return false;
      if (featStatus !== 'all' && featStatus !== 'open' && f.status !== featStatus) return false;
      if (featArea !== 'all' && f.target_area !== featArea) return false;
      if (q) {
        const hay = `${f.title} ${f.slug} ${f.problem_statement} ${f.use_case_project}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [features, featQuery, featStatus, featArea]);

  async function handlePublishStandard(e: React.FormEvent) {
    e.preventDefault();
    setPubError(null);
    setPubSubmitting(true);
    try {
      const tagsList = pubTags
        .split(',')
        .map((t) => t.trim())
        .filter(Boolean);
      const res = await fetch('/api/hub/standards', {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          ...activeHostIdPayload,
          slug: pubSlug.trim() || undefined,
          title: pubTitle.trim(),
          category: pubCategory,
          severity: pubSeverity,
          tags: tagsList,
          author_project: pubProject.trim() || 'control-plane',
          summary: pubSummary.trim(),
          content_markdown: pubContent.trim(),
          examples_markdown: pubExamples.trim() || undefined,
          anti_patterns_markdown: pubAntiPatterns.trim() || undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setPubError(data.error || 'Failed to publish standard.');
        return;
      }
      const nextSlug = data.standard?.slug as string | undefined;
      setPubTitle('');
      setPubSlug('');
      setPubSummary('');
      setPubContent('');
      setPubExamples('');
      setPubAntiPatterns('');
      setShowPublishForm(false);
      setBanner(`Published standard "${data.standard?.title || nextSlug}".`);
      await loadHubOverview();
      if (nextSlug) setSelectedStdSlug(nextSlug);
    } catch {
      setPubError('Network error while publishing standard.');
    } finally {
      setPubSubmitting(false);
    }
  }

  async function handleEndorseStandard(slug: string, kind: 'adopted' | 'helpful') {
    setStdActionBusy(true);
    setError(null);
    try {
      const res = await fetch('/api/hub/standards', {
        method: 'PATCH',
        headers: authHeaders,
        body: JSON.stringify({
          operation: 'endorse',
          ...activeHostIdPayload,
          slug,
          kind,
          project_name: endorseProject.trim() || 'console-review',
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setError(data.error || 'Failed to record endorsement.');
        return;
      }
      setBanner(
        kind === 'adopted'
          ? `Recorded project adoption for "${slug}".`
          : `Marked "${slug}" as helpful.`
      );
      await loadHubOverview();
    } finally {
      setStdActionBusy(false);
    }
  }

  async function handleReviewStandard(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedStandard) return;
    setStdActionBusy(true);
    setError(null);
    try {
      const res = await fetch('/api/hub/standards', {
        method: 'PATCH',
        headers: authHeaders,
        body: JSON.stringify({
          operation: 'review',
          ...activeHostIdPayload,
          slug: selectedStandard.slug,
          trust_level: reviewTrust,
          moderation_notes: reviewNotes.trim(),
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setError(data.error || 'Failed to update trust level.');
        return;
      }
      setBanner(`Updated "${selectedStandard.slug}" trust level to ${reviewTrust}.`);
      setSelectedStdDetail(null);
      await loadHubOverview();
    } finally {
      setStdActionBusy(false);
    }
  }

  function toggleCheckedSlug(slug: string) {
    setCheckedSlugs((prev) =>
      prev.includes(slug) ? prev.filter((s) => s !== slug) : [...prev, slug].slice(0, 25)
    );
  }

  async function handleBatchReview(targetTrust: HubTrustLevel) {
    if (checkedSlugs.length === 0) return;
    setBatchReviewBusy(true);
    setError(null);
    try {
      const notes = batchReviewNotes.trim();
      const items = checkedSlugs.slice(0, 25).map((slug) => ({
        slug,
        trust_level: targetTrust,
        ...(notes ? { moderation_notes: notes } : {}),
      }));
      const res = await fetch('/api/hub/standards', {
        method: 'PATCH',
        headers: authHeaders,
        body: JSON.stringify({
          operation: 'review_batch',
          ...activeHostIdPayload,
          items,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setError(data.error || 'Failed to batch-review selected standards.');
        return;
      }
      const appliedCount = typeof data.count === 'number' ? data.count : items.length;
      const errCount = typeof data.error_count === 'number' ? data.error_count : 0;
      setCheckedSlugs([]);
      setBatchReviewNotes('');
      setSelectedStdDetail(null);
      setBanner(
        `Batch moderation complete: updated ${appliedCount} standard${appliedCount === 1 ? '' : 's'} to ${targetTrust}${
          errCount > 0 ? ` (${errCount} skipped with errors)` : ''
        }.`
      );
      await loadHubOverview();
    } catch {
      setError('Network error while batch-reviewing standards.');
    } finally {
      setBatchReviewBusy(false);
    }
  }

  async function handleCreateFeature(e: React.FormEvent) {
    e.preventDefault();
    setNewFeatError(null);
    setNewFeatSubmitting(true);
    try {
      const res = await fetch('/api/hub/features', {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          ...activeHostIdPayload,
          title: newFeatTitle.trim(),
          target_area: newFeatArea,
          priority: newFeatPriority,
          use_case_project: newFeatProject.trim() || 'control-plane',
          problem_statement: newFeatProblem.trim(),
          proposed_solution: newFeatSolution.trim() || undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setNewFeatError(data.error || 'Failed to submit feature request.');
        return;
      }
      const createdId = data.feature_request?.id as string | undefined;
      setNewFeatTitle('');
      setNewFeatProblem('');
      setNewFeatSolution('');
      setShowFeatureForm(false);
      setBanner(`Submitted feature request "${data.feature_request?.title || createdId}".`);
      await loadHubOverview();
      if (createdId) setSelectedFeatureId(createdId);
    } catch {
      setNewFeatError('Network error while submitting feature request.');
    } finally {
      setNewFeatSubmitting(false);
    }
  }

  async function handleVoteFeature(featureId: string) {
    setFeatActionBusy(true);
    setError(null);
    try {
      const res = await fetch('/api/hub/features', {
        method: 'PATCH',
        headers: authHeaders,
        body: JSON.stringify({
          operation: 'vote',
          ...activeHostIdPayload,
          id: featureId,
          project_name: voteProject.trim() || 'console-admin',
          use_case_note: voteNote.trim() || undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setError(data.error || 'Failed to record vote.');
        return;
      }
      setVoteNote('');
      setBanner(`Recorded upvote (${data.votes_count} total votes).`);
      await loadHubOverview();
    } finally {
      setFeatActionBusy(false);
    }
  }

  async function handleAddComment(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedFeature || !commentBody.trim()) return;
    setFeatActionBusy(true);
    setError(null);
    try {
      const res = await fetch('/api/hub/features', {
        method: 'PATCH',
        headers: authHeaders,
        body: JSON.stringify({
          operation: 'comment',
          ...activeHostIdPayload,
          id: selectedFeature.id,
          body_markdown: commentBody.trim(),
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setError(data.error || 'Failed to post comment.');
        return;
      }
      setCommentBody('');
      setBanner('Added discussion comment.');
      await loadHubOverview();
    } finally {
      setFeatActionBusy(false);
    }
  }

  async function handleTriageFeature(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedFeature) return;
    setFeatActionBusy(true);
    setError(null);
    try {
      const res = await fetch('/api/hub/features', {
        method: 'PATCH',
        headers: authHeaders,
        body: JSON.stringify({
          operation: 'triage',
          ...activeHostIdPayload,
          id: selectedFeature.id,
          status: triageStatus,
          priority: triagePriority,
          admin_response: triageResponse.trim(),
          workaround_standard_slug: triageWorkaround.trim() || null,
          shipped_in_version: triageShippedVersion.trim() || null,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setError(data.error || 'Failed to triage feature request.');
        return;
      }
      setBanner(`Triaged feature request to "${FEATURE_STATUS_LABEL[triageStatus]}".`);
      await loadHubOverview();
    } finally {
      setFeatActionBusy(false);
    }
  }

  async function handleSaveStorage(dryRun: boolean) {
    setCfgBusy(true);
    setCfgError(null);
    setCfgResult(null);
    try {
      const res = await fetch('/api/hub/storage', {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          ...activeHostIdPayload,
          driver: cfgDriver,
          mariadb_alias: cfgDriver === 'mariadb' ? cfgAlias.trim() : null,
          table_prefix: cfgPrefix.trim() || 'hub_',
          require_approval: cfgRequireApproval,
          allow_collaborative_edits: cfgAllowCollab,
          migrate_from_sqlite: cfgDriver === 'mariadb' ? cfgMigrate : false,
          dry_run: dryRun,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setCfgError(data.error || 'Failed to update storage configuration.');
        return;
      }
      if (dryRun) {
        setCfgResult(
          `Dry-run passed: driver=${data.driver}${data.mariadb_alias ? ` (alias "${data.mariadb_alias}", prefix "${data.table_prefix}")` : ''}.`
        );
      } else {
        setCfgResult(
          `Saved storage configuration: active backend is ${data.driver.toUpperCase()}${data.mariadb_alias ? ` via alias "${data.mariadb_alias}"` : ' (local SQLite)'}.`
        );
        await loadHubOverview();
      }
    } catch {
      setCfgError('Network error while saving storage configuration.');
    } finally {
      setCfgBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold tracking-tight text-slate-900">
            Agent Hub
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            Central best-practices knowledge base and platform feature request roadmap shared by AI agents across projects.
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {activeHost && (
            <div className="inline-flex rounded-lg border border-slate-200 bg-white p-0.5 text-xs">
              <button
                type="button"
                onClick={() => {
                  setCheckedSlugs([]);
                  setSelectedStdDetail(null);
                  setScopePreference('php_host');
                }}
                className={`px-2.5 py-1.5 rounded-md font-medium transition-colors ${
                  targetScope === 'php_host'
                    ? 'bg-slate-900 text-white'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                PHP Host: {activeHost.name}
              </button>
              <button
                type="button"
                onClick={() => {
                  setCheckedSlugs([]);
                  setSelectedStdDetail(null);
                  setScopePreference('control_plane');
                }}
                className={`px-2.5 py-1.5 rounded-md font-medium transition-colors ${
                  targetScope === 'control_plane'
                    ? 'bg-slate-900 text-white'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Control Plane Hub
              </button>
            </div>
          )}

          <button
            type="button"
            onClick={() => void loadHubOverview()}
            disabled={loading}
            className="h-9 px-3 bg-white hover:bg-slate-50 border border-slate-300 rounded-lg text-xs font-medium text-slate-700 inline-flex items-center gap-1.5 whitespace-nowrap disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {/* KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <button
          type="button"
          onClick={() => {
            setActiveTab('standards');
            setStdTrust('verified');
            setShowPublishForm(false);
          }}
          className="text-left bg-white border border-slate-200 hover:border-slate-300 rounded-xl p-4 transition-colors"
        >
          <div className="text-xs font-medium text-slate-500">Verified Standards</div>
          <div className="mt-1.5 flex items-baseline gap-2">
            <span className="text-2xl font-bold tracking-tight text-slate-900 tabular-nums">
              {storage?.counts.standards_verified ?? 0}
            </span>
            <span className="text-xs text-slate-500 tabular-nums">
              of {storage?.counts.standards_total ?? 0} total
            </span>
          </div>
        </button>

        <button
          type="button"
          onClick={() => {
            setActiveTab('standards');
            setStdTrust('community');
            setStdCategory('all');
            setStdQuery('');
            setShowPublishForm(false);
            const firstPending = standards.find((s) => s.trust_level === 'community');
            if (firstPending) {
              setSelectedStdSlug(firstPending.slug);
            }
          }}
          className={`text-left rounded-xl p-4 border transition-colors ${
            (storage?.counts.standards_community ?? 0) > 0
              ? 'bg-amber-50/60 border-amber-300 hover:border-amber-400'
              : activeTab === 'standards' && stdTrust === 'community'
                ? 'bg-slate-50 border-blue-400 ring-1 ring-blue-200'
                : 'bg-white border-slate-200 hover:border-slate-300'
          }`}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-slate-600">Community Drafts</span>
            {(storage?.counts.standards_community ?? 0) > 0 ? (
              <span className="text-[11px] font-medium text-amber-800">Review →</span>
            ) : (
              <span className="text-[11px] font-medium text-emerald-700">Queue clear</span>
            )}
          </div>
          <div className="mt-1.5 flex items-baseline gap-2">
            <span className="text-2xl font-bold tracking-tight text-slate-900 tabular-nums">
              {storage?.counts.standards_community ?? 0}
            </span>
            <span className="text-xs text-slate-600">awaiting review</span>
          </div>
        </button>

        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <div className="text-xs font-medium text-slate-500">Open Feature Requests</div>
          <div className="mt-1.5 flex items-baseline gap-2">
            <span className="text-2xl font-bold tracking-tight text-slate-900 tabular-nums">
              {storage?.counts.features_open ?? 0}
            </span>
            <span className="text-xs text-slate-500 tabular-nums">
              {storage?.counts.feature_votes_total ?? 0} votes
            </span>
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <div className="text-xs font-medium text-slate-500">Storage Backend</div>
          <div className="mt-1.5 flex items-baseline gap-2 min-w-0">
            <span className="text-lg font-bold tracking-tight text-slate-900 truncate">
              {storage?.driver === 'mariadb' ? 'MariaDB' : 'SQLite'}
            </span>
            <span className="text-xs font-mono text-slate-500 truncate">
              {storage?.driver === 'mariadb'
                ? storage.mariadb_alias || 'bound'
                : storage?.fts_engine || 'fts5'}
            </span>
          </div>
        </div>
      </div>

      {/* Feedback banners */}
      {banner && (
        <div className="flex items-center justify-between gap-3 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-sm text-emerald-900">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-600" />
            <span>{banner}</span>
          </div>
          <button
            type="button"
            onClick={() => setBanner(null)}
            className="text-emerald-700 hover:text-emerald-900 p-0.5"
            aria-label="Dismiss notice"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {error && (
        <div className="flex items-center justify-between gap-3 rounded-lg border border-rose-200 bg-rose-50 px-4 py-2.5 text-sm text-rose-900">
          <div className="flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0 text-rose-600" />
            <span>{error}</span>
          </div>
          <button
            type="button"
            onClick={() => setError(null)}
            className="text-rose-700 hover:text-rose-900 p-0.5"
            aria-label="Dismiss error"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Sub-navigation Tabs */}
      <div className="border-b border-slate-200 flex items-center gap-6 overflow-x-auto">
        {(
          [
            { id: 'standards', label: 'Best Practices & Standards', icon: BookMarked },
            { id: 'features', label: 'Feature Requests', icon: Lightbulb },
            { id: 'autofeed', label: 'Auto-Feed', icon: Sparkles },
            { id: 'storage', label: 'Storage & Policies', icon: Database },
          ] as const
        ).map((tab) => {
          const Icon = tab.icon;
          const isActive = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={`pb-3 text-sm font-medium inline-flex items-center gap-2 border-b-2 transition-colors whitespace-nowrap ${
                isActive
                  ? 'border-blue-600 text-blue-700'
                  : 'border-transparent text-slate-600 hover:text-slate-900'
              }`}
            >
              <Icon className="w-4 h-4" />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      {/* TAB 1: STANDARDS KNOWLEDGE BASE */}
      {activeTab === 'standards' && (
        <div className="space-y-4">
          <div className="flex flex-col md:flex-row md:items-center gap-3">
            <div className="relative flex-1 min-w-0">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="search"
                value={stdQuery}
                onChange={(e) => setStdQuery(e.target.value)}
                placeholder="Search standards by title, slug, tag, or project..."
                aria-label="Search standards"
                className="w-full h-9 pl-9 pr-3 text-sm bg-white border border-slate-300 rounded-lg text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-blue-600"
              />
            </div>

            <div className="flex items-center gap-2 flex-wrap">
              <select
                aria-label="Filter standards by category"
                value={stdCategory}
                onChange={(e) => setStdCategory(e.target.value)}
                className="h-9 px-2.5 text-xs bg-white border border-slate-300 rounded-lg text-slate-800"
              >
                <option value="all">All categories</option>
                {HUB_STANDARD_CATEGORIES.map((cat) => (
                  <option key={cat} value={cat}>
                    {cat}
                  </option>
                ))}
              </select>

              <select
                aria-label="Filter standards by trust level"
                value={stdTrust}
                onChange={(e) => setStdTrust(e.target.value)}
                className="h-9 px-2.5 text-xs bg-white border border-slate-300 rounded-lg text-slate-800"
              >
                <option value="all">All trust levels</option>
                <option value="verified">Verified</option>
                <option value="community">Community</option>
                <option value="deprecated">Deprecated</option>
                <option value="archived">Archived</option>
              </select>

              <button
                type="button"
                onClick={() => {
                  setPubError(null);
                  setShowPublishForm((v) => !v);
                }}
                className="h-9 px-3.5 bg-blue-600 hover:bg-blue-700 text-white text-xs font-medium rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>{showPublishForm ? 'Close Form' : 'Publish Standard'}</span>
              </button>
            </div>
          </div>

          {/* Batch Moderation Bar */}
          {(checkedSlugs.length > 0 || (stdTrust === 'community' && filteredStandards.length > 0)) && (
            <div className="rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 flex flex-col lg:flex-row lg:items-center justify-between gap-2.5">
              <div className="flex items-center gap-2.5 flex-wrap text-xs text-slate-700">
                <button
                  type="button"
                  onClick={() => {
                    const visibleSlugs = filteredStandards.slice(0, 25).map((s) => s.slug);
                    const allSelected =
                      visibleSlugs.length > 0 && visibleSlugs.every((s) => checkedSlugs.includes(s));
                    setCheckedSlugs(allSelected ? [] : visibleSlugs);
                  }}
                  className="h-7 px-2.5 bg-white hover:bg-slate-100 border border-slate-300 rounded-md font-medium text-slate-700"
                >
                  {filteredStandards.length > 0 &&
                  filteredStandards.slice(0, 25).every((s) => checkedSlugs.includes(s.slug))
                    ? 'Clear selection'
                    : `Select visible (${Math.min(filteredStandards.length, 25)})`}
                </button>
                <span className="font-medium tabular-nums">
                  {checkedSlugs.length} selected
                </span>
              </div>

              {checkedSlugs.length > 0 && (
                <div className="flex items-center gap-2 flex-wrap">
                  <input
                    type="text"
                    value={batchReviewNotes}
                    onChange={(e) => setBatchReviewNotes(e.target.value)}
                    placeholder="Moderation note (optional)"
                    aria-label="Batch moderation note"
                    className="h-7 px-2.5 text-xs bg-white border border-slate-300 rounded-md w-52"
                  />
                  <button
                    type="button"
                    disabled={batchReviewBusy}
                    onClick={() => void handleBatchReview('verified')}
                    className="h-7 px-2.5 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-medium rounded-md disabled:opacity-50"
                  >
                    Approve ({checkedSlugs.length})
                  </button>
                  <button
                    type="button"
                    disabled={batchReviewBusy}
                    onClick={() => void handleBatchReview('deprecated')}
                    className="h-7 px-2.5 bg-white hover:bg-slate-100 border border-slate-300 text-slate-700 text-xs font-medium rounded-md disabled:opacity-50"
                  >
                    Deprecate
                  </button>
                  <button
                    type="button"
                    disabled={batchReviewBusy}
                    onClick={() => void handleBatchReview('archived')}
                    className="h-7 px-2.5 bg-white hover:bg-rose-50 border border-rose-200 text-rose-700 text-xs font-medium rounded-md disabled:opacity-50"
                  >
                    Archive
                  </button>
                </div>
              )}
            </div>
          )}

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
            {/* Standards List */}
            <div className="lg:col-span-5 bg-white border border-slate-200 rounded-xl divide-y divide-slate-100 overflow-hidden max-h-[760px] overflow-y-auto">
              {extraTrustLoading ? (
                <div className="p-6 text-sm text-slate-500 text-center">
                  Loading {stdTrust} standards…
                </div>
              ) : filteredStandards.length === 0 ? (
                stdTrust === 'community' && !stdQuery.trim() && stdCategory === 'all' ? (
                  <div className="p-6 text-center space-y-2.5">
                    <CheckCircle2 className="w-6 h-6 text-emerald-600 mx-auto" />
                    <div className="text-sm font-semibold text-slate-900">
                      No community drafts awaiting moderation
                    </div>
                    <p className="text-xs text-slate-600 max-w-xs mx-auto leading-relaxed">
                      {(storage?.counts.standards_verified ?? 0) > 0
                        ? `All ${storage?.counts.standards_verified ?? 0} active standards are already verified.`
                        : 'There are currently no pending community drafts in this hub.'}
                    </p>
                    <button
                      type="button"
                      onClick={() => setStdTrust('all')}
                      className="mt-1 h-8 px-3 bg-white hover:bg-slate-50 border border-slate-300 rounded-lg text-xs font-medium text-slate-700"
                    >
                      Show all standards
                    </button>
                  </div>
                ) : (
                  <div className="p-6 text-center space-y-2">
                    <div className="text-sm text-slate-500">
                      No standards match your current filters.
                    </div>
                    {(stdTrust !== 'all' || stdCategory !== 'all' || stdQuery.trim() !== '') && (
                      <button
                        type="button"
                        onClick={() => {
                          setStdTrust('all');
                          setStdCategory('all');
                          setStdQuery('');
                        }}
                        className="h-8 px-3 bg-white hover:bg-slate-50 border border-slate-300 rounded-lg text-xs font-medium text-slate-700"
                      >
                        Reset filters
                      </button>
                    )}
                  </div>
                )
              ) : (
                filteredStandards.map((std) => {
                  const selected = !showPublishForm && std.slug === selectedStdSlug;
                  const checked = checkedSlugs.includes(std.slug);
                  return (
                    <div
                      key={std.id}
                      className={`flex items-start gap-2.5 px-3.5 py-3.5 transition-colors ${
                        selected ? 'bg-blue-50/70' : 'hover:bg-slate-50'
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleCheckedSlug(std.slug)}
                        aria-label={`Select ${std.title} for batch review`}
                        className="mt-1 h-3.5 w-3.5 rounded border-slate-300 text-blue-600 focus:ring-blue-500 shrink-0"
                      />
                      <button
                        type="button"
                        onClick={() => {
                          setShowPublishForm(false);
                          setSelectedStdSlug(std.slug);
                          setSelectedStdDetail(null);
                          setSelectedStdRevisions([]);
                          setReviewTrust(std.trust_level);
                          setReviewNotes(std.moderation_notes || '');
                        }}
                        className="flex-1 min-w-0 text-left block"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <span className="text-sm font-semibold text-slate-900 leading-snug">
                            {std.title}
                          </span>
                          <span className="text-xs font-mono text-slate-500 shrink-0 tabular-nums">
                            v{std.version}
                          </span>
                        </div>
                        <p className="mt-1 text-xs text-slate-600 line-clamp-2">{std.summary}</p>
                        <div className="mt-2 flex items-center gap-1.5 text-xs text-slate-500 flex-wrap">
                          <span className={`font-medium capitalize ${TRUST_COLOR[std.trust_level]}`}>
                            {std.trust_level}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono text-slate-700">
                            {SEVERITY_LABEL[std.severity]}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span>{std.category}</span>
                          {std.author_project && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="truncate max-w-[140px]">{std.author_project}</span>
                            </>
                          )}
                          <span aria-hidden="true">·</span>
                          <span className="tabular-nums">{std.adopted_count} adopted</span>
                        </div>
                      </button>
                    </div>
                  );
                })
              )}
            </div>

            {/* Right Pane: Publish Form or Standard Detail */}
            <div className="lg:col-span-7 bg-white border border-slate-200 rounded-xl p-5">
              {showPublishForm ? (
                <form onSubmit={handlePublishStandard} className="space-y-4">
                  <div className="flex items-center justify-between border-b border-slate-100 pb-3">
                    <div>
                      <h2 className="text-base font-semibold text-slate-900">
                        Publish Best Practice / Engineering Standard
                      </h2>
                      <p className="text-xs text-slate-500 mt-0.5">
                        Server-side secret scanning automatically blocks API keys, tokens, and private keys.
                      </p>
                    </div>
                  </div>

                  {pubError && (
                    <div
                      role="alert"
                      className="rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-900 flex items-start gap-2"
                    >
                      <AlertTriangle className="w-4 h-4 shrink-0 text-rose-600 mt-0.5" />
                      <span>{pubError}</span>
                    </div>
                  )}

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label htmlFor="hub-std-title" className="block text-xs font-medium text-slate-700 mb-1">
                        Title
                      </label>
                      <input
                        id="hub-std-title"
                        required
                        minLength={4}
                        maxLength={140}
                        value={pubTitle}
                        onChange={(e) => setPubTitle(e.target.value)}
                        placeholder="e.g. Parameterized PDO Queries for Shared Hosts"
                        className="w-full h-9 px-3 text-sm border border-slate-300 rounded-lg"
                      />
                    </div>
                    <div>
                      <label htmlFor="hub-std-slug" className="block text-xs font-medium text-slate-700 mb-1">
                        Slug (optional)
                      </label>
                      <input
                        id="hub-std-slug"
                        value={pubSlug}
                        onChange={(e) => setPubSlug(e.target.value)}
                        placeholder="auto-generated-from-title"
                        className="w-full h-9 px-3 text-sm font-mono border border-slate-300 rounded-lg"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div>
                      <label htmlFor="hub-std-category" className="block text-xs font-medium text-slate-700 mb-1">
                        Category
                      </label>
                      <select
                        id="hub-std-category"
                        value={pubCategory}
                        onChange={(e) => setPubCategory(e.target.value as HubStandardCategory)}
                        className="w-full h-9 px-2.5 text-sm border border-slate-300 rounded-lg bg-white"
                      >
                        {HUB_STANDARD_CATEGORIES.map((c) => (
                          <option key={c} value={c}>
                            {c}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label htmlFor="hub-std-severity" className="block text-xs font-medium text-slate-700 mb-1">
                        Severity
                      </label>
                      <select
                        id="hub-std-severity"
                        value={pubSeverity}
                        onChange={(e) => setPubSeverity(e.target.value as HubStandardSeverity)}
                        className="w-full h-9 px-2.5 text-sm border border-slate-300 rounded-lg bg-white"
                      >
                        <option value="must">MUST — Mandatory</option>
                        <option value="should">SHOULD — Recommended</option>
                        <option value="tip">TIP — Optional</option>
                      </select>
                    </div>
                    <div>
                      <label htmlFor="hub-std-project" className="block text-xs font-medium text-slate-700 mb-1">
                        Source Project
                      </label>
                      <input
                        id="hub-std-project"
                        value={pubProject}
                        onChange={(e) => setPubProject(e.target.value)}
                        placeholder="e.g. billing-portal"
                        className="w-full h-9 px-3 text-sm border border-slate-300 rounded-lg"
                      />
                    </div>
                  </div>

                  <div>
                    <label htmlFor="hub-std-tags" className="block text-xs font-medium text-slate-700 mb-1">
                      Tags (comma-separated)
                    </label>
                    <input
                      id="hub-std-tags"
                      value={pubTags}
                      onChange={(e) => setPubTags(e.target.value)}
                      placeholder="php8, sqlite, security"
                      className="w-full h-9 px-3 text-sm border border-slate-300 rounded-lg"
                    />
                  </div>

                  <div>
                    <label htmlFor="hub-std-summary" className="block text-xs font-medium text-slate-700 mb-1">
                      Summary (10–400 chars)
                    </label>
                    <textarea
                      id="hub-std-summary"
                      required
                      minLength={10}
                      maxLength={400}
                      rows={2}
                      value={pubSummary}
                      onChange={(e) => setPubSummary(e.target.value)}
                      placeholder="Concise one-sentence summary shown in search results and agent onboarding."
                      className="w-full p-2.5 text-sm border border-slate-300 rounded-lg"
                    />
                  </div>

                  <div>
                    <label htmlFor="hub-std-content" className="block text-xs font-medium text-slate-700 mb-1">
                      Guidance Markdown (min 20 chars)
                    </label>
                    <textarea
                      id="hub-std-content"
                      required
                      minLength={20}
                      rows={5}
                      value={pubContent}
                      onChange={(e) => setPubContent(e.target.value)}
                      placeholder="Explain the rule, rationale, and verification checklist..."
                      className="w-full p-2.5 text-sm font-mono border border-slate-300 rounded-lg"
                    />
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label htmlFor="hub-std-examples" className="block text-xs font-medium text-slate-700 mb-1">
                        Examples Markdown (optional)
                      </label>
                      <textarea
                        id="hub-std-examples"
                        rows={3}
                        value={pubExamples}
                        onChange={(e) => setPubExamples(e.target.value)}
                        placeholder="```php ... ```"
                        className="w-full p-2.5 text-xs font-mono border border-slate-300 rounded-lg"
                      />
                    </div>
                    <div>
                      <label htmlFor="hub-std-anti" className="block text-xs font-medium text-slate-700 mb-1">
                        Anti-Patterns Markdown (optional)
                      </label>
                      <textarea
                        id="hub-std-anti"
                        rows={3}
                        value={pubAntiPatterns}
                        onChange={(e) => setPubAntiPatterns(e.target.value)}
                        placeholder="- Never ..."
                        className="w-full p-2.5 text-xs font-mono border border-slate-300 rounded-lg"
                      />
                    </div>
                  </div>

                  <div className="flex items-center justify-end gap-2 pt-2">
                    <button
                      type="button"
                      onClick={() => setShowPublishForm(false)}
                      className="h-9 px-3.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      disabled={pubSubmitting}
                      className="h-9 px-4 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-lg disabled:opacity-50"
                    >
                      {pubSubmitting ? 'Publishing...' : 'Publish Standard'}
                    </button>
                  </div>
                </form>
              ) : selectedStandard ? (
                <div className="space-y-5">
                  <div className="border-b border-slate-100 pb-4">
                    <div className="flex items-center gap-2 text-xs text-slate-500 flex-wrap">
                      <span className={`font-semibold uppercase ${TRUST_COLOR[selectedStandard.trust_level]}`}>
                        {selectedStandard.trust_level}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono font-semibold text-slate-800">
                        {SEVERITY_LABEL[selectedStandard.severity]}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>{selectedStandard.category}</span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono text-slate-600">v{selectedStandard.version}</span>
                      {selectedStandard.author_project && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>project: {selectedStandard.author_project}</span>
                        </>
                      )}
                    </div>

                    <h2 className="mt-1.5 text-lg font-bold text-slate-900">
                      {selectedStandard.title}
                    </h2>
                    <div className="mt-1 text-xs font-mono text-slate-500">
                      papihost://standards/{selectedStandard.slug}
                    </div>
                    <p className="mt-2.5 text-sm text-slate-700">{selectedStandard.summary}</p>

                    {selectedStandard.tags.length > 0 && (
                      <div className="mt-2.5 flex items-center gap-2 flex-wrap text-xs text-slate-500">
                        {selectedStandard.tags.map((tag) => (
                          <button
                            key={tag}
                            type="button"
                            onClick={() => setStdQuery(tag)}
                            className="font-mono text-blue-700 hover:underline"
                          >
                            #{tag}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>

                  {selectedStandard.untrusted_notice && (
                    <div className="rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-900 flex items-start gap-2">
                      <AlertTriangle className="w-4 h-4 shrink-0 text-amber-600 mt-0.5" />
                      <span>{selectedStandard.untrusted_notice}</span>
                    </div>
                  )}

                  <div>
                    <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-500 mb-2">
                      Standard Guidance
                    </h3>
                    {selectedStandard.content_markdown ? (
                      renderMarkdownBlocks(selectedStandard.content_markdown)
                    ) : selectedStdDetailLoading ? (
                      <p className="text-xs text-slate-500">Loading full standard guidance...</p>
                    ) : (
                      <p className="text-xs text-slate-500">No guidance body available.</p>
                    )}
                  </div>

                  {selectedStandard.examples_markdown && (
                    <div>
                      <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-500 mb-2">
                        Examples
                      </h3>
                      {renderMarkdownBlocks(selectedStandard.examples_markdown)}
                    </div>
                  )}

                  {selectedStandard.anti_patterns_markdown && (
                    <div>
                      <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-500 mb-2">
                        Anti-Patterns
                      </h3>
                      {renderMarkdownBlocks(selectedStandard.anti_patterns_markdown)}
                    </div>
                  )}

                  {/* Endorsement bar */}
                  <div className="rounded-lg border border-slate-200 bg-slate-50 p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div className="flex items-center gap-2 flex-1 min-w-0">
                      <input
                        type="text"
                        value={endorseProject}
                        onChange={(e) => setEndorseProject(e.target.value)}
                        placeholder="Project name (optional)"
                        aria-label="Project name for adoption"
                        className="h-8 px-2.5 text-xs bg-white border border-slate-300 rounded-md w-full sm:w-44"
                      />
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        disabled={stdActionBusy}
                        onClick={() => void handleEndorseStandard(selectedStandard.slug, 'adopted')}
                        className="h-8 px-3 bg-white hover:bg-slate-100 border border-slate-300 rounded-md text-xs font-medium text-slate-800 inline-flex items-center gap-1.5 tabular-nums"
                      >
                        <Check className="w-3.5 h-3.5 text-emerald-600" />
                        <span>Adopted ({selectedStandard.adopted_count})</span>
                      </button>
                      <button
                        type="button"
                        disabled={stdActionBusy}
                        onClick={() => void handleEndorseStandard(selectedStandard.slug, 'helpful')}
                        className="h-8 px-3 bg-white hover:bg-slate-100 border border-slate-300 rounded-md text-xs font-medium text-slate-800 inline-flex items-center gap-1.5 tabular-nums"
                      >
                        <ThumbsUp className="w-3.5 h-3.5 text-blue-600" />
                        <span>Helpful ({selectedStandard.helpful_count})</span>
                      </button>
                    </div>
                  </div>

                  {/* Admin Moderation */}
                  <form
                    onSubmit={handleReviewStandard}
                    className="rounded-lg border border-slate-200 p-4 space-y-3"
                  >
                    <div className="flex items-center gap-2 text-xs font-semibold text-slate-800">
                      <ShieldCheck className="w-4 h-4 text-blue-600" />
                      <span>Admin Trust Review</span>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                      <select
                        aria-label="Trust level"
                        value={reviewTrust}
                        onChange={(e) => setReviewTrust(e.target.value as HubTrustLevel)}
                        className="h-8 px-2.5 text-xs border border-slate-300 rounded-md bg-white"
                      >
                        <option value="verified">verified (Onboarding eligible)</option>
                        <option value="community">community (Unverified)</option>
                        <option value="deprecated">deprecated</option>
                        <option value="archived">archived</option>
                      </select>
                      <input
                        type="text"
                        value={reviewNotes}
                        onChange={(e) => setReviewNotes(e.target.value)}
                        placeholder="Moderation note..."
                        aria-label="Moderation note"
                        className="sm:col-span-2 h-8 px-2.5 text-xs border border-slate-300 rounded-md"
                      />
                    </div>
                    <div className="flex items-center justify-between text-xs text-slate-500">
                      <span>
                        Author: {selectedStandard.author_actor} · Updated{' '}
                        {formatShortTime(selectedStandard.updated_at)}
                      </span>
                      <button
                        type="submit"
                        disabled={stdActionBusy}
                        className="h-8 px-3 bg-slate-900 hover:bg-slate-800 text-white text-xs font-medium rounded-md disabled:opacity-50"
                      >
                        Save Review
                      </button>
                    </div>
                  </form>

                  {/* Revision History */}
                  {selectedStdRevisions.length > 0 && (
                    <div className="border-t border-slate-100 pt-4">
                      <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-700 mb-2">
                        <History className="w-3.5 h-3.5 text-slate-500" />
                        <span>Revision History ({selectedStdRevisions.length})</span>
                      </div>
                      <ul className="space-y-1.5 text-xs text-slate-600">
                        {selectedStdRevisions.map((rev) => (
                          <li key={rev.id} className="flex items-center justify-between gap-2">
                            <span className="truncate">
                              <span className="font-mono font-semibold text-slate-800">
                                v{rev.version}
                              </span>{' '}
                              — {rev.change_note} ({rev.editor_actor})
                            </span>
                            <span className="text-slate-400 shrink-0">
                              {formatShortTime(rev.created_at)}
                            </span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>
              ) : (
                <div className="py-12 text-center text-sm text-slate-500">
                  Select a standard from the list or publish a new best practice.
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: FEATURE REQUESTS ROADMAP */}
      {activeTab === 'features' && (
        <div className="space-y-4">
          <div className="flex flex-col md:flex-row md:items-center gap-3">
            <div className="relative flex-1 min-w-0">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="search"
                value={featQuery}
                onChange={(e) => setFeatQuery(e.target.value)}
                placeholder="Search feature requests by title, problem, or project..."
                aria-label="Search feature requests"
                className="w-full h-9 pl-9 pr-3 text-sm bg-white border border-slate-300 rounded-lg text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-blue-600"
              />
            </div>

            <div className="flex items-center gap-2 flex-wrap">
              <select
                aria-label="Filter features by status"
                value={featStatus}
                onChange={(e) => setFeatStatus(e.target.value)}
                className="h-9 px-2.5 text-xs bg-white border border-slate-300 rounded-lg text-slate-800"
              >
                <option value="all">All statuses</option>
                <option value="open">Open only</option>
                <option value="submitted">Submitted</option>
                <option value="triaged">Triaged</option>
                <option value="planned">Planned</option>
                <option value="in_progress">In Progress</option>
                <option value="shipped">Shipped</option>
                <option value="declined">Declined</option>
                <option value="duplicate">Duplicate</option>
              </select>

              <select
                aria-label="Filter features by target area"
                value={featArea}
                onChange={(e) => setFeatArea(e.target.value)}
                className="h-9 px-2.5 text-xs bg-white border border-slate-300 rounded-lg text-slate-800"
              >
                <option value="all">All areas</option>
                {HUB_FEATURE_AREAS.map((area) => (
                  <option key={area} value={area}>
                    {area}
                  </option>
                ))}
              </select>

              <button
                type="button"
                onClick={() => {
                  setNewFeatError(null);
                  setShowFeatureForm((v) => !v);
                }}
                className="h-9 px-3.5 bg-blue-600 hover:bg-blue-700 text-white text-xs font-medium rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>{showFeatureForm ? 'Close Form' : 'Submit Request'}</span>
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
            {/* Feature List */}
            <div className="lg:col-span-5 bg-white border border-slate-200 rounded-xl divide-y divide-slate-100 overflow-hidden">
              {filteredFeatures.length === 0 ? (
                <div className="p-6 text-sm text-slate-500 text-center">
                  No feature requests match your current filters.
                </div>
              ) : (
                filteredFeatures.map((feat) => {
                  const selected = !showFeatureForm && feat.id === selectedFeatureId;
                  return (
                    <div
                      key={feat.id}
                      className={`px-4 py-3.5 flex items-start gap-3 transition-colors ${
                        selected ? 'bg-blue-50/70' : 'hover:bg-slate-50'
                      }`}
                    >
                      <button
                        type="button"
                        disabled={featActionBusy}
                        onClick={() => void handleVoteFeature(feat.id)}
                        title="Upvote this feature request"
                        className="shrink-0 w-11 py-1.5 rounded-lg border border-slate-200 bg-white hover:border-blue-400 hover:text-blue-700 flex flex-col items-center justify-center text-slate-700 transition-colors"
                      >
                        <ArrowUp className="w-3.5 h-3.5" />
                        <span className="text-xs font-semibold tabular-nums">
                          {feat.votes_count}
                        </span>
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          setShowFeatureForm(false);
                          setSelectedFeatureId(feat.id);
                          setSelectedFeatureVotes([]);
                          setSelectedFeatureComments([]);
                          setTriageStatus(feat.status);
                          setTriagePriority(feat.priority);
                          setTriageResponse(feat.admin_response || '');
                          setTriageWorkaround(feat.workaround_standard_slug || '');
                          setTriageShippedVersion(feat.shipped_in_version || '');
                        }}
                        className="flex-1 min-w-0 text-left"
                      >
                        <div className="text-sm font-semibold text-slate-900 leading-snug">
                          {feat.title}
                        </div>
                        <p className="mt-1 text-xs text-slate-600 line-clamp-2">
                          {feat.problem_statement}
                        </p>
                        <div className="mt-2 flex items-center gap-1.5 text-xs text-slate-500 flex-wrap">
                          <span className={`font-medium ${FEATURE_STATUS_COLOR[feat.status]}`}>
                            {FEATURE_STATUS_LABEL[feat.status]}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span className={`capitalize ${PRIORITY_COLOR[feat.priority]}`}>
                            {feat.priority}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono">{feat.target_area}</span>
                          <span aria-hidden="true">·</span>
                          <span className="tabular-nums">
                            {feat.comments_count}{' '}
                            {feat.comments_count === 1 ? 'comment' : 'comments'}
                          </span>
                        </div>
                      </button>
                    </div>
                  );
                })
              )}
            </div>

            {/* Right Pane: Submit Form or Feature Detail */}
            <div className="lg:col-span-7 bg-white border border-slate-200 rounded-xl p-5">
              {showFeatureForm ? (
                <form onSubmit={handleCreateFeature} className="space-y-4">
                  <div className="border-b border-slate-100 pb-3">
                    <h2 className="text-base font-semibold text-slate-900">
                      Submit Central Platform Feature Request
                    </h2>
                    <p className="text-xs text-slate-500 mt-0.5">
                      Check existing requests first and upvote duplicates instead of creating a separate entry.
                    </p>
                  </div>

                  {newFeatError && (
                    <div
                      role="alert"
                      className="rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-900 flex items-start gap-2"
                    >
                      <AlertTriangle className="w-4 h-4 shrink-0 text-rose-600 mt-0.5" />
                      <span>{newFeatError}</span>
                    </div>
                  )}

                  <div>
                    <label htmlFor="hub-feat-title" className="block text-xs font-medium text-slate-700 mb-1">
                      Title
                    </label>
                    <input
                      id="hub-feat-title"
                      required
                      minLength={6}
                      maxLength={140}
                      value={newFeatTitle}
                      onChange={(e) => setNewFeatTitle(e.target.value)}
                      placeholder="e.g. Support SQLite-to-MariaDB Incremental Delta Sync"
                      className="w-full h-9 px-3 text-sm border border-slate-300 rounded-lg"
                    />
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div>
                      <label htmlFor="hub-feat-area" className="block text-xs font-medium text-slate-700 mb-1">
                        Target Area
                      </label>
                      <select
                        id="hub-feat-area"
                        value={newFeatArea}
                        onChange={(e) => setNewFeatArea(e.target.value as HubFeatureArea)}
                        className="w-full h-9 px-2.5 text-sm border border-slate-300 rounded-lg bg-white"
                      >
                        {HUB_FEATURE_AREAS.map((area) => (
                          <option key={area} value={area}>
                            {area}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label htmlFor="hub-feat-priority" className="block text-xs font-medium text-slate-700 mb-1">
                        Priority
                      </label>
                      <select
                        id="hub-feat-priority"
                        value={newFeatPriority}
                        onChange={(e) => setNewFeatPriority(e.target.value as HubFeaturePriority)}
                        className="w-full h-9 px-2.5 text-sm border border-slate-300 rounded-lg bg-white"
                      >
                        <option value="low">Low</option>
                        <option value="medium">Medium</option>
                        <option value="high">High</option>
                        <option value="blocker">Blocker</option>
                      </select>
                    </div>
                    <div>
                      <label htmlFor="hub-feat-project" className="block text-xs font-medium text-slate-700 mb-1">
                        Use-Case Project
                      </label>
                      <input
                        id="hub-feat-project"
                        value={newFeatProject}
                        onChange={(e) => setNewFeatProject(e.target.value)}
                        placeholder="e.g. storefront-v2"
                        className="w-full h-9 px-3 text-sm border border-slate-300 rounded-lg"
                      />
                    </div>
                  </div>

                  <div>
                    <label htmlFor="hub-feat-problem" className="block text-xs font-medium text-slate-700 mb-1">
                      Problem Statement (min 15 chars)
                    </label>
                    <textarea
                      id="hub-feat-problem"
                      required
                      minLength={15}
                      rows={4}
                      value={newFeatProblem}
                      onChange={(e) => setNewFeatProblem(e.target.value)}
                      placeholder="Describe the workflow bottleneck or missing MCP capability..."
                      className="w-full p-2.5 text-sm border border-slate-300 rounded-lg"
                    />
                  </div>

                  <div>
                    <label htmlFor="hub-feat-solution" className="block text-xs font-medium text-slate-700 mb-1">
                      Proposed Solution (optional)
                    </label>
                    <textarea
                      id="hub-feat-solution"
                      rows={3}
                      value={newFeatSolution}
                      onChange={(e) => setNewFeatSolution(e.target.value)}
                      placeholder="Suggested MCP tool name, payload shape, or guardrails..."
                      className="w-full p-2.5 text-sm border border-slate-300 rounded-lg"
                    />
                  </div>

                  <div className="flex items-center justify-end gap-2 pt-2">
                    <button
                      type="button"
                      onClick={() => setShowFeatureForm(false)}
                      className="h-9 px-3.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      disabled={newFeatSubmitting}
                      className="h-9 px-4 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-lg disabled:opacity-50"
                    >
                      {newFeatSubmitting ? 'Submitting...' : 'Submit Feature Request'}
                    </button>
                  </div>
                </form>
              ) : selectedFeature ? (
                <div className="space-y-5">
                  <div className="border-b border-slate-100 pb-4">
                    <div className="flex items-center gap-2 text-xs text-slate-500 flex-wrap">
                      <span className={`font-semibold ${FEATURE_STATUS_COLOR[selectedFeature.status]}`}>
                        {FEATURE_STATUS_LABEL[selectedFeature.status]}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className={`capitalize font-medium ${PRIORITY_COLOR[selectedFeature.priority]}`}>
                        {selectedFeature.priority} priority
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono">{selectedFeature.target_area}</span>
                      {selectedFeature.shipped_in_version && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono text-emerald-700">
                            shipped in {selectedFeature.shipped_in_version}
                          </span>
                        </>
                      )}
                    </div>

                    <h2 className="mt-1.5 text-lg font-bold text-slate-900">
                      {selectedFeature.title}
                    </h2>
                    <div className="mt-1 text-xs text-slate-500">
                      Requested by <span className="font-mono">{selectedFeature.author_actor}</span>
                      {selectedFeature.use_case_project
                        ? ` for ${selectedFeature.use_case_project}`
                        : ''}{' '}
                      · {formatShortTime(selectedFeature.created_at)}
                    </div>
                  </div>

                  <div>
                    <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-500 mb-1.5">
                      Problem Statement
                    </h3>
                    {renderMarkdownBlocks(selectedFeature.problem_statement)}
                  </div>

                  {selectedFeature.proposed_solution && (
                    <div>
                      <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-500 mb-1.5">
                        Proposed Solution
                      </h3>
                      {renderMarkdownBlocks(selectedFeature.proposed_solution)}
                    </div>
                  )}

                  {selectedFeature.admin_response && (
                    <div className="rounded-lg border border-blue-200 bg-blue-50/70 p-3.5 text-xs text-blue-950">
                      <div className="font-semibold mb-1">Official Platform Response</div>
                      <p className="leading-relaxed">{selectedFeature.admin_response}</p>
                    </div>
                  )}

                  {/* Endorse / Vote bar */}
                  <div className="rounded-lg border border-slate-200 bg-slate-50 p-3.5 space-y-2.5">
                    <div className="flex flex-col sm:flex-row gap-2">
                      <input
                        type="text"
                        value={voteProject}
                        onChange={(e) => setVoteProject(e.target.value)}
                        placeholder="Project name"
                        aria-label="Project name for upvote"
                        className="h-8 px-2.5 text-xs bg-white border border-slate-300 rounded-md sm:w-36"
                      />
                      <input
                        type="text"
                        value={voteNote}
                        onChange={(e) => setVoteNote(e.target.value)}
                        placeholder="Add your project's use-case note (optional)..."
                        aria-label="Use-case note"
                        className="h-8 px-2.5 text-xs bg-white border border-slate-300 rounded-md flex-1"
                      />
                      <button
                        type="button"
                        disabled={featActionBusy}
                        onClick={() => void handleVoteFeature(selectedFeature.id)}
                        className="h-8 px-3 bg-blue-600 hover:bg-blue-700 text-white text-xs font-medium rounded-md inline-flex items-center gap-1.5 shrink-0 tabular-nums"
                      >
                        <ArrowUp className="w-3.5 h-3.5" />
                        <span>Upvote ({selectedFeature.votes_count})</span>
                      </button>
                    </div>

                    {selectedFeatureVotes.length > 0 && (
                      <div className="text-xs text-slate-500 pt-1">
                        Endorsed by:{' '}
                        {selectedFeatureVotes
                          .map((v) => v.project_name || v.actor)
                          .slice(0, 6)
                          .join(', ')}
                      </div>
                    )}
                  </div>

                  {/* Discussion Comments */}
                  <div className="space-y-3 border-t border-slate-100 pt-4">
                    <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-700">
                      <MessageSquare className="w-3.5 h-3.5 text-slate-500" />
                      <span>Discussion ({selectedFeatureComments.length})</span>
                    </div>

                    {selectedFeatureComments.length > 0 && (
                      <div className="space-y-2.5">
                        {selectedFeatureComments.map((c) => (
                          <div
                            key={c.id}
                            className="rounded-lg border border-slate-200 bg-slate-50/60 p-3 text-xs"
                          >
                            <div className="flex items-center justify-between text-slate-500 mb-1">
                              <span className="font-mono font-medium text-slate-700">
                                {c.author_actor} ({c.author_tier})
                              </span>
                              <span>{formatShortTime(c.created_at)}</span>
                            </div>
                            <p className="text-slate-700 whitespace-pre-wrap">{c.body_markdown}</p>
                          </div>
                        ))}
                      </div>
                    )}

                    <form onSubmit={handleAddComment} className="flex gap-2">
                      <input
                        type="text"
                        value={commentBody}
                        onChange={(e) => setCommentBody(e.target.value)}
                        placeholder="Add a technical note or workaround comment..."
                        aria-label="Add feature comment"
                        className="flex-1 h-8 px-2.5 text-xs border border-slate-300 rounded-md"
                      />
                      <button
                        type="submit"
                        disabled={featActionBusy || commentBody.trim().length < 3}
                        className="h-8 px-3 bg-white hover:bg-slate-50 border border-slate-300 text-xs font-medium text-slate-800 rounded-md disabled:opacity-50"
                      >
                        Post Comment
                      </button>
                    </form>
                  </div>

                  {/* Admin Triage */}
                  <form
                    onSubmit={handleTriageFeature}
                    className="rounded-lg border border-slate-200 p-4 space-y-3"
                  >
                    <div className="flex items-center gap-2 text-xs font-semibold text-slate-800">
                      <ShieldCheck className="w-4 h-4 text-blue-600" />
                      <span>Admin Triage & Roadmap Status</span>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                      <select
                        aria-label="Feature status"
                        value={triageStatus}
                        onChange={(e) => setTriageStatus(e.target.value as HubFeatureStatus)}
                        className="h-8 px-2.5 text-xs border border-slate-300 rounded-md bg-white"
                      >
                        {(Object.keys(FEATURE_STATUS_LABEL) as HubFeatureStatus[]).map((st) => (
                          <option key={st} value={st}>
                            {FEATURE_STATUS_LABEL[st]}
                          </option>
                        ))}
                      </select>
                      <select
                        aria-label="Feature priority"
                        value={triagePriority}
                        onChange={(e) => setTriagePriority(e.target.value as HubFeaturePriority)}
                        className="h-8 px-2.5 text-xs border border-slate-300 rounded-md bg-white"
                      >
                        <option value="low">Low</option>
                        <option value="medium">Medium</option>
                        <option value="high">High</option>
                        <option value="blocker">Blocker</option>
                      </select>
                      <input
                        type="text"
                        value={triageShippedVersion}
                        onChange={(e) => setTriageShippedVersion(e.target.value)}
                        placeholder="Shipped version (e.g. 1.5.0)"
                        aria-label="Shipped in version"
                        className="h-8 px-2.5 text-xs font-mono border border-slate-300 rounded-md"
                      />
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      <input
                        type="text"
                        value={triageWorkaround}
                        onChange={(e) => setTriageWorkaround(e.target.value)}
                        placeholder="Workaround standard slug (optional)"
                        aria-label="Workaround standard slug"
                        className="h-8 px-2.5 text-xs font-mono border border-slate-300 rounded-md"
                      />
                      <input
                        type="text"
                        value={triageResponse}
                        onChange={(e) => setTriageResponse(e.target.value)}
                        placeholder="Official roadmap note..."
                        aria-label="Official admin response"
                        className="h-8 px-2.5 text-xs border border-slate-300 rounded-md"
                      />
                    </div>
                    <div className="flex justify-end">
                      <button
                        type="submit"
                        disabled={featActionBusy}
                        className="h-8 px-3.5 bg-slate-900 hover:bg-slate-800 text-white text-xs font-medium rounded-md disabled:opacity-50"
                      >
                        Save Triage
                      </button>
                    </div>
                  </form>
                </div>
              ) : (
                <div className="py-12 text-center text-sm text-slate-500">
                  Select a feature request or submit a new proposal.
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* TAB 3: STORAGE & POLICIES */}
      {activeTab === 'storage' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
          {/* Active Storage Summary */}
          <div className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-5 space-y-4">
            <div className="flex items-center gap-2">
              <HardDrive className="w-4 h-4 text-slate-700" />
              <h2 className="text-base font-semibold text-slate-900">Active Storage Engine</h2>
            </div>

            <dl className="divide-y divide-slate-100 text-sm">
              <div className="py-2.5 flex items-center justify-between gap-2">
                <dt className="text-slate-500">Driver</dt>
                <dd className="font-mono font-semibold text-slate-900">
                  {storage?.driver === 'mariadb' ? 'mariadb' : 'sqlite (default)'}
                </dd>
              </div>
              <div className="py-2.5 flex items-center justify-between gap-2">
                <dt className="text-slate-500">Search Index</dt>
                <dd className="font-mono text-slate-800">{storage?.fts_engine || 'fts5'}</dd>
              </div>
              <div className="py-2.5 flex items-center justify-between gap-2">
                <dt className="text-slate-500">Location / Alias</dt>
                <dd className="font-mono text-xs text-slate-800 truncate max-w-[220px]">
                  {storage?.driver === 'mariadb'
                    ? `${storage.mariadb_alias || '—'} (${storage.table_prefix || 'hub_'}*)`
                    : storage?.sqlite_path || 'storage/data/hub.sqlite'}
                </dd>
              </div>
              <div className="py-2.5 flex items-center justify-between gap-2">
                <dt className="text-slate-500">Standards / Revisions</dt>
                <dd className="tabular-nums text-slate-800">
                  {storage?.counts.standards_total ?? 0} / {storage?.counts.revisions_total ?? 0}
                </dd>
              </div>
              <div className="py-2.5 flex items-center justify-between gap-2">
                <dt className="text-slate-500">Features / Votes / Comments</dt>
                <dd className="tabular-nums text-slate-800">
                  {storage?.counts.features_total ?? 0} / {storage?.counts.feature_votes_total ?? 0} /{' '}
                  {storage?.counts.feature_comments_total ?? 0}
                </dd>
              </div>
            </dl>

            <div className="rounded-lg border border-slate-200 bg-slate-50 p-3.5 text-xs text-slate-600 space-y-1.5">
              <div className="font-semibold text-slate-800">When to upgrade SQLite to MariaDB</div>
              <p>
                SQLite (<span className="font-mono">DELETE</span> journal mode) works zero-config for up to ~10–15 concurrent agents. Bind a registered MariaDB alias when running high-concurrency multi-agent writes or multi-node PHP-FPM pools.
              </p>
            </div>
          </div>

          {/* Root Admin Binding & Governance Form */}
          <div className="lg:col-span-7 bg-white border border-slate-200 rounded-xl p-5 space-y-5">
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                Root-Admin Storage Binding & Governance
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Reuses PapiHost&apos;s encrypted MariaDB credential vault. Member agents never receive raw SQL access to the hub database.
              </p>
            </div>

            {cfgResult && (
              <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs text-emerald-900 flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-600" />
                <span>{cfgResult}</span>
              </div>
            )}

            {cfgError && (
              <div
                role="alert"
                className="rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-900 flex items-center gap-2"
              >
                <AlertTriangle className="w-4 h-4 shrink-0 text-rose-600" />
                <span>{cfgError}</span>
              </div>
            )}

            <div className="space-y-2">
              <span className="block text-xs font-medium text-slate-700">Storage Driver</span>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <button
                  type="button"
                  onClick={() => setCfgDriver('sqlite')}
                  className={`p-3 rounded-lg border text-left transition-colors ${
                    cfgDriver === 'sqlite'
                      ? 'border-blue-600 bg-blue-50/50'
                      : 'border-slate-200 hover:border-slate-300'
                  }`}
                >
                  <div className="text-sm font-semibold text-slate-900">SQLite (Default)</div>
                  <div className="text-xs text-slate-500 mt-0.5">
                    Zero-config local DB with FTS5 and NFS-safe DELETE mode.
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => setCfgDriver('mariadb')}
                  className={`p-3 rounded-lg border text-left transition-colors ${
                    cfgDriver === 'mariadb'
                      ? 'border-blue-600 bg-blue-50/50'
                      : 'border-slate-200 hover:border-slate-300'
                  }`}
                >
                  <div className="text-sm font-semibold text-slate-900">MariaDB (Registered Alias)</div>
                  <div className="text-xs text-slate-500 mt-0.5">
                    Row-level InnoDB locking & FULLTEXT for high concurrency.
                  </div>
                </button>
              </div>
            </div>

            {cfgDriver === 'mariadb' && (
              <div className="space-y-3 rounded-lg border border-slate-200 bg-slate-50/70 p-4">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="hub-mariadb-alias" className="block text-xs font-medium text-slate-700 mb-1">
                      Registered MariaDB Alias
                    </label>
                    {mariaDbAliases.length > 0 ? (
                      <select
                        id="hub-mariadb-alias"
                        value={cfgAlias}
                        onChange={(e) => setCfgAlias(e.target.value)}
                        className="w-full h-9 px-2.5 text-sm font-mono bg-white border border-slate-300 rounded-lg"
                      >
                        <option value="">Select alias...</option>
                        {mariaDbAliases.map((db) => (
                          <option key={db.alias} value={db.alias}>
                            {db.alias} ({db.database}{db.allowWrites ? '' : ' · read-only'})
                          </option>
                        ))}
                      </select>
                    ) : (
                      <input
                        id="hub-mariadb-alias"
                        type="text"
                        value={cfgAlias}
                        onChange={(e) => setCfgAlias(e.target.value)}
                        placeholder="e.g. central_hub_db"
                        className="w-full h-9 px-3 text-sm font-mono bg-white border border-slate-300 rounded-lg"
                      />
                    )}
                  </div>

                  <div>
                    <label htmlFor="hub-table-prefix" className="block text-xs font-medium text-slate-700 mb-1">
                      Table Prefix
                    </label>
                    <input
                      id="hub-table-prefix"
                      type="text"
                      value={cfgPrefix}
                      onChange={(e) => setCfgPrefix(e.target.value)}
                      placeholder="hub_"
                      className="w-full h-9 px-3 text-sm font-mono bg-white border border-slate-300 rounded-lg"
                    />
                  </div>
                </div>

                <label className="flex items-start gap-2.5 text-xs text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={cfgMigrate}
                    onChange={(e) => setCfgMigrate(e.target.checked)}
                    className="mt-0.5 rounded border-slate-300"
                  />
                  <span>
                    Migrate existing SQLite standards, revisions, feature requests, votes, and comments into MariaDB (idempotent upsert).
                  </span>
                </label>
              </div>
            )}

            <div className="space-y-2.5 border-t border-slate-100 pt-4">
              <span className="block text-xs font-medium text-slate-700">Moderation & Collaboration Policies</span>

              <label className="flex items-start gap-2.5 text-xs text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={cfgRequireApproval}
                  onChange={(e) => setCfgRequireApproval(e.target.checked)}
                  className="mt-0.5 rounded border-slate-300"
                />
                <span>
                  Require admin verification before newly published member standards appear in default search results.
                </span>
              </label>

              <label className="flex items-start gap-2.5 text-xs text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={cfgAllowCollab}
                  onChange={(e) => setCfgAllowCollab(e.target.checked)}
                  className="mt-0.5 rounded border-slate-300"
                />
                <span>
                  Allow other project agents to propose versioned updates to community standards (with optimistic version locking).
                </span>
              </label>
            </div>

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                disabled={cfgBusy}
                onClick={() => void handleSaveStorage(true)}
                className="h-9 px-3.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 disabled:opacity-50"
              >
                Validate (Dry Run)
              </button>
              <button
                type="button"
                disabled={cfgBusy}
                onClick={() => void handleSaveStorage(false)}
                className="h-9 px-4 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-lg disabled:opacity-50"
              >
                {cfgBusy ? 'Saving...' : 'Save Storage Configuration'}
              </button>
            </div>
          </div>
        </div>
      )}
      {/* TAB 4: AUTO-FEED AUTOMATION & GEMINI DISTILLER */}
      {activeTab === 'autofeed' && (
        <AgentHubAutoFeedTab
          token={token}
          activeHost={activeHost}
          targetScope={targetScope}
          onPublished={async (slug) => {
            await loadHubOverview();
            if (slug) {
              setSelectedStdSlug(slug);
            }
          }}
          onOpenStandard={(slug) => {
            setSelectedStdSlug(slug);
            setActiveTab('standards');
          }}
        />
      )}
    </div>
  );
}
