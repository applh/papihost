'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Ban,
  Check,
  Copy,
  Eye,
  Link2,
  RefreshCw,
  Share2,
  ShieldCheck,
  Users,
} from 'lucide-react';
import type { HostProxyCall } from '@/hooks/use-host-proxy';
import type { MemberRecord } from './types';
import { formatShortTime } from './types';

export interface WorkspaceShareRecord {
  share_id: string;
  owner_member_id: string;
  share_type: 'link' | 'member_grant';
  path_or_prefix: string;
  is_prefix: boolean;
  target_member_id: string | null;
  disposition: 'attachment' | 'inline';
  label: string | null;
  max_downloads: number | null;
  download_count: number;
  remaining_downloads: number | null;
  status: 'active' | 'revoked' | 'expired' | 'exhausted';
  created_by: string;
  created_at: string;
  expires_at: string | null;
  revoked_at: string | null;
  last_accessed_at: string | null;
  relative_url?: string;
  url?: string;
}

interface ShareCounts {
  owned_links: number;
  owned_grants: number;
  received_grants: number;
  active: number;
  revoked: number;
  expired: number;
  exhausted: number;
}

interface WorkspaceSharesTabProps {
  memberId: string;
  members: MemberRecord[];
  proxyCall: HostProxyCall;
  vfsPaths: string[];
  initialPath?: string;
}

function formatShareStatus(status: WorkspaceShareRecord['status']): {
  label: string;
  dotClass: string;
  textClass: string;
} {
  switch (status) {
    case 'active':
      return { label: 'Active', dotClass: 'bg-emerald-600', textClass: 'text-emerald-700' };
    case 'revoked':
      return { label: 'Revoked', dotClass: 'bg-red-600', textClass: 'text-red-700' };
    case 'exhausted':
      return { label: 'Limit reached', dotClass: 'bg-amber-600', textClass: 'text-amber-700' };
    default:
      return { label: 'Expired', dotClass: 'bg-slate-400', textClass: 'text-slate-600' };
  }
}

export default function WorkspaceSharesTab({
  memberId,
  members,
  proxyCall,
  vfsPaths,
  initialPath = '',
}: WorkspaceSharesTabProps) {
  const [shares, setShares] = useState<WorkspaceShareRecord[]>([]);
  const [counts, setCounts] = useState<ShareCounts | null>(null);
  const [scope, setScope] = useState<'all' | 'owned' | 'received'>('all');
  const [statusFilter, setStatusFilter] = useState<'active' | 'all'>('active');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Create form state
  const [mode, setMode] = useState<'link' | 'member_grant'>('link');
  const [pathOrPrefix, setPathOrPrefix] = useState(initialPath);
  const [targetMemberId, setTargetMemberId] = useState('');
  const [expiresInSeconds, setExpiresInSeconds] = useState('3600');
  const [maxDownloads, setMaxDownloads] = useState('');
  const [inlinePreview, setInlinePreview] = useState(false);
  const [label, setLabel] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [dryRunPreview, setDryRunPreview] = useState<WorkspaceShareRecord | null>(null);
  const [mintedShare, setMintedShare] = useState<WorkspaceShareRecord | null>(null);

  // Row interaction state
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [confirmRevokeId, setConfirmRevokeId] = useState<string | null>(null);
  const [revokingId, setRevokingId] = useState<string | null>(null);

  const otherActiveMembers = useMemo(
    () =>
      members.filter(
        (m) =>
          m.id.toLowerCase() !== memberId.toLowerCase() &&
          (m.status === undefined || m.status === 'active')
      ),
    [members, memberId]
  );

  const loadShares = useCallback(
    async (nextScope = scope, nextStatus = statusFilter) => {
      if (!memberId) return;
      setLoading(true);
      setError(null);
      try {
        const res = await proxyCall<{
          shares?: WorkspaceShareRecord[];
          counts?: ShareCounts;
        }>('workspace.share.list', {
          member_id: memberId,
          scope: nextScope,
          status: nextStatus,
          limit: 100,
        });
        if (!res.ok) {
          setShares([]);
          setCounts(null);
          setError(
            res.error ||
              'Could not load workspace shares. Ensure the PHP host agent is upgraded to v1.7.0+.'
          );
          return;
        }
        setShares(Array.isArray(res.data?.shares) ? res.data.shares : []);
        setCounts(res.data?.counts ?? null);
      } finally {
        setLoading(false);
      }
    },
    [memberId, proxyCall, scope, statusFilter]
  );

  useEffect(() => {
    if (!memberId) return;
    let cancelled = false;
    void proxyCall<{ shares?: WorkspaceShareRecord[]; counts?: ShareCounts }>(
      'workspace.share.list',
      {
        member_id: memberId,
        scope,
        status: statusFilter,
        limit: 100,
      }
    ).then((res) => {
      if (cancelled) return;
      if (!res.ok) {
        setShares([]);
        setCounts(null);
        setError(
          res.error ||
            'Could not load workspace shares. Ensure the PHP host agent is upgraded to v1.7.0+.'
        );
        return;
      }
      setError(null);
      setShares(Array.isArray(res.data?.shares) ? res.data.shares : []);
      setCounts(res.data?.counts ?? null);
    });
    return () => {
      cancelled = true;
    };
  }, [memberId, proxyCall, scope, statusFilter]);

  async function handleCopyText(id: string, value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedId(id);
      setTimeout(() => {
        setCopiedId((cur) => (cur === id ? null : cur));
      }, 1800);
    } catch {
      setError('Could not copy to clipboard in this browser context.');
    }
  }

  async function submitCreate(dryRun: boolean) {
    const cleanPath = pathOrPrefix.trim();
    if (!memberId || !cleanPath) return;
    if (mode === 'member_grant' && !targetMemberId.trim()) {
      setError('Select a target member to receive this cross-member read grant.');
      return;
    }

    setSubmitting(true);
    setError(null);
    setNotice(null);
    if (!dryRun) {
      setDryRunPreview(null);
    }

    try {
      const payload: Record<string, unknown> = {
        member_id: memberId,
        path_or_prefix: cleanPath,
        dry_run: dryRun,
      };
      const ttlNum = Number(expiresInSeconds.trim());
      if (Number.isFinite(ttlNum) && ttlNum >= 30) {
        payload.expires_in_seconds = Math.round(ttlNum);
      }
      if (label.trim()) {
        payload.label = label.trim();
      }
      if (mode === 'member_grant') {
        payload.target_member_id = targetMemberId.trim();
      } else {
        payload.disposition = inlinePreview ? 'inline' : 'attachment';
        if (maxDownloads.trim()) {
          const cap = Number(maxDownloads.trim());
          if (Number.isFinite(cap) && cap >= 1) {
            payload.max_downloads = Math.round(cap);
          }
        }
      }

      const res = await proxyCall<{ share?: WorkspaceShareRecord; dry_run?: boolean }>(
        'workspace.share.create',
        payload
      );
      if (!res.ok || !res.data?.share) {
        setError(res.error || 'Could not create workspace share.');
        return;
      }

      if (dryRun) {
        setDryRunPreview(res.data.share);
        setNotice(
          `Dry-run validated (${res.data.share.share_type === 'member_grant' ? 'cross-member grant' : `link · ${res.data.share.disposition}`}). No record written.`
        );
      } else {
        setMintedShare(res.data.share);
        setDryRunPreview(null);
        setLabel('');
        setNotice(
          res.data.share.share_type === 'member_grant'
            ? `Granted read-only access to "${res.data.share.path_or_prefix}" for ${res.data.share.target_member_id}.`
            : `Created revocable share link ${res.data.share.share_id}.`
        );
        await loadShares(scope, statusFilter);
      }
    } finally {
      setSubmitting(false);
    }
  }

  async function handleRevoke(shareId: string) {
    if (!memberId) return;
    setRevokingId(shareId);
    setError(null);
    setNotice(null);
    try {
      const res = await proxyCall('workspace.share.revoke', {
        member_id: memberId,
        share_id: shareId,
      });
      if (!res.ok) {
        setError(res.error || `Failed to revoke share ${shareId}.`);
        return;
      }
      setConfirmRevokeId(null);
      setMintedShare((cur) => (cur?.share_id === shareId ? null : cur));
      setNotice(`Revoked share ${shareId} immediately.`);
      await loadShares(scope, statusFilter);
    } finally {
      setRevokingId(null);
    }
  }

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
      {/* Left: Create Revocable Share Link or Cross-Member Prefix Read Grant */}
      <section className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-5 space-y-4">
        <div className="flex items-center justify-between gap-2 pb-3 border-b border-slate-200">
          <div className="flex items-center gap-2">
            <Share2 className="w-4 h-4 text-blue-600" />
            <h3 className="font-display text-sm font-semibold text-slate-900">
              Share VFS Files ({memberId})
            </h3>
          </div>
        </div>

        <div className="inline-flex w-full items-center p-1 bg-slate-100 rounded-lg">
          <button
            type="button"
            onClick={() => {
              setMode('link');
              setExpiresInSeconds('3600');
              setDryRunPreview(null);
            }}
            className={`flex-1 px-3 py-1.5 text-xs font-medium rounded-md transition-colors inline-flex items-center justify-center gap-1.5 whitespace-nowrap ${
              mode === 'link'
                ? 'bg-white text-slate-900 shadow-sm'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Link2 className="w-3.5 h-3.5" />
            <span>External Link</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setMode('member_grant');
              setExpiresInSeconds('86400');
              setDryRunPreview(null);
            }}
            className={`flex-1 px-3 py-1.5 text-xs font-medium rounded-md transition-colors inline-flex items-center justify-center gap-1.5 whitespace-nowrap ${
              mode === 'member_grant'
                ? 'bg-white text-slate-900 shadow-sm'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Users className="w-3.5 h-3.5" />
            <span>Cross-Member Grant</span>
          </button>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void submitCreate(false);
          }}
          className="space-y-3 text-xs"
        >
          <div>
            <label htmlFor="share-path-input" className="block text-slate-700 font-medium mb-1">
              {mode === 'link' ? 'VFS File Path' : 'VFS Folder or File Prefix'}
            </label>
            <input
              id="share-path-input"
              type="text"
              required
              list="workspace-vfs-share-paths"
              value={pathOrPrefix}
              onChange={(e) => setPathOrPrefix(e.target.value)}
              placeholder={mode === 'link' ? 'exports/report.pdf' : 'shared/assets'}
              className="w-full h-9 px-3 font-mono bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-blue-600"
            />
            <datalist id="workspace-vfs-share-paths">
              {vfsPaths.slice(0, 80).map((p) => (
                <option key={p} value={p} />
              ))}
            </datalist>
          </div>

          {mode === 'member_grant' ? (
            <div>
              <label htmlFor="share-target-member" className="block text-slate-700 font-medium mb-1">
                Recipient Workspace Member (Read-Only)
              </label>
              <select
                id="share-target-member"
                required
                value={targetMemberId}
                onChange={(e) => setTargetMemberId(e.target.value)}
                className="w-full h-9 px-3 font-mono bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-blue-600"
              >
                <option value="">Select active member...</option>
                {otherActiveMembers.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name} ({m.id})
                  </option>
                ))}
              </select>
              <p className="mt-1 text-[11px] text-slate-500">
                Grants read-only access under this prefix using <span className="font-mono">owner_member_id</span> without sharing tokens.
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label htmlFor="share-max-dl" className="block text-slate-700 font-medium mb-1">
                  Max Downloads (optional)
                </label>
                <input
                  id="share-max-dl"
                  type="number"
                  min={1}
                  max={100000}
                  value={maxDownloads}
                  onChange={(e) => setMaxDownloads(e.target.value)}
                  placeholder="Unlimited"
                  className="w-full h-9 px-3 font-mono tabular-nums bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-blue-600"
                />
              </div>
              <div className="flex flex-col justify-end">
                <label className="inline-flex items-center gap-2 h-9 px-2.5 bg-slate-50 border border-slate-200 rounded-lg cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={inlinePreview}
                    onChange={(e) => setInlinePreview(e.target.checked)}
                    className="rounded border-slate-300 text-blue-600 focus:ring-blue-600"
                  />
                  <span className="text-slate-700 font-medium">Inline preview</span>
                </label>
              </div>
            </div>
          )}

          {mode === 'link' && inlinePreview && (
            <p className="text-[11px] text-slate-500">
              Safe inline preview headers apply strictly to PNG, JPEG, WEBP, and PDF with sandboxed CSP; all other formats download as attachments.
            </p>
          )}

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label htmlFor="share-ttl" className="block text-slate-700 font-medium mb-1">
                Expires In (seconds)
              </label>
              <input
                id="share-ttl"
                type="number"
                min={30}
                max={2592000}
                required
                value={expiresInSeconds}
                onChange={(e) => setExpiresInSeconds(e.target.value)}
                className="w-full h-9 px-3 font-mono tabular-nums bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-blue-600"
              />
            </div>
            <div>
              <label htmlFor="share-label" className="block text-slate-700 font-medium mb-1">
                Label (optional)
              </label>
              <input
                id="share-label"
                type="text"
                maxLength={120}
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                placeholder="Client handoff"
                className="w-full h-9 px-3 bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-blue-600"
              />
            </div>
          </div>

          <div className="flex items-center gap-2 pt-1">
            <button
              type="button"
              disabled={submitting || !pathOrPrefix.trim()}
              onClick={() => void submitCreate(true)}
              className="h-9 px-3.5 bg-white hover:bg-slate-50 border border-slate-300 disabled:opacity-50 text-slate-700 font-medium rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap"
            >
              <Eye className="w-3.5 h-3.5" />
              <span>Dry Run</span>
            </button>
            <button
              type="submit"
              disabled={submitting || !pathOrPrefix.trim()}
              className="h-9 px-4 bg-blue-600 hover:bg-blue-700 disabled:bg-blue-400 text-white font-medium rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap"
            >
              <ShieldCheck className="w-3.5 h-3.5" />
              <span>
                {submitting
                  ? 'Saving...'
                  : mode === 'link'
                    ? 'Mint Share Link'
                    : 'Grant Read Access'}
              </span>
            </button>
          </div>
        </form>

        {dryRunPreview && (
          <div className="text-xs bg-slate-50 border border-slate-200 rounded-lg p-3 space-y-1">
            <div className="font-medium text-slate-900">Dry-Run Validation Passed</div>
            <div className="font-mono text-[11px] text-slate-600 tabular-nums">
              {dryRunPreview.share_type === 'member_grant'
                ? `Grant ${dryRunPreview.path_or_prefix} → ${dryRunPreview.target_member_id}`
                : `Link ${dryRunPreview.path_or_prefix} · disposition: ${dryRunPreview.disposition}`}
              {dryRunPreview.expires_at ? ` · expires ${formatShortTime(dryRunPreview.expires_at)}` : ''}
            </div>
          </div>
        )}

        {mintedShare && mintedShare.url && (
          <div className="text-xs bg-blue-50/70 border border-blue-200 rounded-lg p-3 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="font-medium text-slate-900">
                Revocable Link Ready ({mintedShare.disposition})
              </span>
              <button
                type="button"
                onClick={() => void handleCopyText(`minted:${mintedShare.share_id}`, mintedShare.url || '')}
                className="h-7 px-2.5 bg-white hover:bg-slate-50 border border-slate-300 text-slate-800 text-[11px] font-medium rounded-md inline-flex items-center gap-1 whitespace-nowrap"
              >
                {copiedId === `minted:${mintedShare.share_id}` ? (
                  <>
                    <Check className="w-3 h-3 text-emerald-600" />
                    <span>Copied</span>
                  </>
                ) : (
                  <>
                    <Copy className="w-3 h-3" />
                    <span>Copy URL</span>
                  </>
                )}
              </button>
            </div>
            <div className="font-mono text-[11px] text-slate-700 bg-white border border-slate-200 rounded px-2.5 py-1.5 break-all">
              {mintedShare.url}
            </div>
          </div>
        )}

        {error && (
          <div className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
            {error}
          </div>
        )}
        {notice && (
          <div className="text-xs text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg px-3 py-2">
            {notice}
          </div>
        )}
      </section>

      {/* Right: Shares & Cross-Member Grants Table */}
      <section className="lg:col-span-7 bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-4 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex items-center p-0.5 bg-slate-100 rounded-md">
              {(['all', 'owned', 'received'] as const).map((s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => setScope(s)}
                  className={`px-2.5 py-1 text-[11px] font-medium rounded transition-colors whitespace-nowrap ${
                    scope === s
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {s === 'all' ? 'All' : s === 'owned' ? 'Owned' : 'Shared With Me'}
                </button>
              ))}
            </div>

            <div className="inline-flex items-center p-0.5 bg-slate-100 rounded-md">
              {(['active', 'all'] as const).map((st) => (
                <button
                  key={st}
                  type="button"
                  onClick={() => setStatusFilter(st)}
                  className={`px-2.5 py-1 text-[11px] font-medium rounded transition-colors whitespace-nowrap ${
                    statusFilter === st
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {st === 'active' ? 'Active Only' : 'Include History'}
                </button>
              ))}
            </div>
          </div>

          <button
            type="button"
            disabled={loading}
            onClick={() => void loadShares(scope, statusFilter)}
            className="h-8 px-3 bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-medium rounded-md inline-flex items-center gap-1.5 whitespace-nowrap"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Reload</span>
          </button>
        </div>

        {counts && (
          <div className="px-4 py-2 border-b border-slate-100 bg-slate-50/70 text-[11px] text-slate-600 font-mono tabular-nums flex flex-wrap items-center gap-x-4 gap-y-1">
            <span>Links: {counts.owned_links}</span>
            <span>Owned grants: {counts.owned_grants}</span>
            <span>Received grants: {counts.received_grants}</span>
            <span>Active: {counts.active}</span>
          </div>
        )}

        <div className="divide-y divide-slate-100 text-xs">
          {shares.length === 0 ? (
            <div className="py-12 px-4 text-center text-slate-500">
              {loading
                ? 'Loading workspace shares...'
                : 'No revocable links or cross-member prefix grants match the active filters.'}
            </div>
          ) : (
            shares.map((item) => {
              const st = formatShareStatus(item.status);
              const isOwned = item.owner_member_id.toLowerCase() === memberId.toLowerCase();
              const isLink = item.share_type === 'link';
              const copyKey = `row:${item.share_id}`;

              return (
                <div
                  key={item.share_id}
                  className="px-4 py-3 flex flex-col sm:flex-row sm:items-start justify-between gap-3"
                >
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                      <span className="font-mono font-medium text-slate-900 break-all">
                        {item.path_or_prefix}
                      </span>
                      <span className={`inline-flex items-center gap-1.5 text-[11px] font-medium ${st.textClass}`}>
                        <span className={`w-1.5 h-1.5 rounded-full ${st.dotClass}`} aria-hidden="true" />
                        <span>{st.label}</span>
                      </span>
                    </div>

                    <div className="text-[11px] text-slate-600">
                      {isLink ? (
                        <span>
                          External HMAC Link · {item.disposition === 'inline' ? 'inline preview' : 'attachment download'}
                        </span>
                      ) : isOwned ? (
                        <span>
                          Cross-member read grant → <span className="font-mono text-slate-900">{item.target_member_id}</span>
                        </span>
                      ) : (
                        <span>
                          Read grant from <span className="font-mono text-slate-900">{item.owner_member_id}</span>
                        </span>
                      )}
                      {item.label && <> · {item.label}</>}
                    </div>

                    <div className="font-mono tabular-nums text-[11px] text-slate-500">
                      {item.share_id}
                      {isLink && (
                        <>
                          {' '}· downloads {item.download_count}
                          {item.max_downloads !== null ? `/${item.max_downloads}` : ' (unlimited)'}
                        </>
                      )}
                      {item.expires_at && <> · exp {formatShortTime(item.expires_at)}</>}
                      {item.revoked_at && <> · revoked {formatShortTime(item.revoked_at)}</>}
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    {isLink && item.url && item.status === 'active' && (
                      <button
                        type="button"
                        onClick={() => void handleCopyText(copyKey, item.url || '')}
                        className="h-7 px-2.5 bg-slate-100 hover:bg-slate-200 text-slate-800 text-[11px] font-medium rounded-md inline-flex items-center gap-1 whitespace-nowrap"
                      >
                        {copiedId === copyKey ? (
                          <>
                            <Check className="w-3 h-3 text-emerald-600" />
                            <span>Copied</span>
                          </>
                        ) : (
                          <>
                            <Copy className="w-3 h-3" />
                            <span>Copy Link</span>
                          </>
                        )}
                      </button>
                    )}

                    {isOwned && item.status === 'active' && (
                      confirmRevokeId === item.share_id ? (
                        <div className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            disabled={revokingId === item.share_id}
                            onClick={() => void handleRevoke(item.share_id)}
                            className="h-7 px-2.5 bg-red-600 hover:bg-red-700 disabled:bg-red-400 text-white text-[11px] font-medium rounded-md whitespace-nowrap"
                          >
                            {revokingId === item.share_id ? 'Revoking...' : 'Confirm Revoke'}
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmRevokeId(null)}
                            className="h-7 px-2 text-[11px] text-slate-500 hover:text-slate-900 whitespace-nowrap"
                          >
                            Cancel
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmRevokeId(item.share_id)}
                          className="h-7 px-2.5 bg-white hover:bg-red-50 border border-slate-300 hover:border-red-300 text-slate-700 hover:text-red-700 text-[11px] font-medium rounded-md inline-flex items-center gap-1 whitespace-nowrap"
                        >
                          <Ban className="w-3 h-3" />
                          <span>Revoke</span>
                        </button>
                      )
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>
      </section>
    </div>
  );
}
