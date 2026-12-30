'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Check,
  Copy,
  FolderArchive,
  KeyRound,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  ShieldOff,
  Trash2,
  UserCheck,
  UserMinus,
  Users,
} from 'lucide-react';
import { useHostProxy } from '@/hooks/use-host-proxy';
import { deriveDirectMcpUrl } from '@/lib/papihostUrls';
import type { HostItem, MemberRecord, NavSection, PhpMcpTokenRecord } from './types';
import { formatBytes, formatShortTime } from './types';

interface MembersPanelProps {
  token: string;
  activeHost: HostItem | null;
  onNavigate: (section: NavSection) => void;
  onOpenWorkspace: (memberId: string) => void;
  onIssueScopedToken: (hostId: string, memberId: string, memberName: string) => void;
}

type ExpiryPreset = 'none' | '24h' | '7d' | '30d' | '90d';

function buildExpiryPayload(preset: ExpiryPreset): Record<string, unknown> {
  if (preset === '24h') return { expires_in_hours: 24 };
  if (preset === '7d') return { expires_in_days: 7 };
  if (preset === '30d') return { expires_in_days: 30 };
  if (preset === '90d') return { expires_in_days: 90 };
  return {};
}


export default function MembersPanel({
  token,
  activeHost,
  onNavigate,
  onOpenWorkspace,
  onIssueScopedToken,
}: MembersPanelProps) {
  const [members, setMembers] = useState<MemberRecord[]>([]);
  const [phpTokens, setPhpTokens] = useState<PhpMcpTokenRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Filters
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'suspended'>('all');

  // Create member form
  const [showCreate, setShowCreate] = useState(false);
  const [newName, setNewName] = useState('');
  const [newEmail, setNewEmail] = useState('');
  const [newId, setNewId] = useState('');
  const [newRole, setNewRole] = useState<'member' | 'admin'>('member');
  const [newAdminExpiry, setNewAdminExpiry] = useState<ExpiryPreset>('7d');
  const [newQuotaMb, setNewQuotaMb] = useState('25');
  const [creating, setCreating] = useState(false);

  // Inline quota edit
  const [editingMemberId, setEditingMemberId] = useState<string | null>(null);
  const [editQuotaMb, setEditQuotaMb] = useState('25');

  // Inline Grant Admin form
  const [grantingMemberId, setGrantingMemberId] = useState<string | null>(null);
  const [grantAdminExpiry, setGrantAdminExpiry] = useState<ExpiryPreset>('24h');
  const [confirmDeleteMemberId, setConfirmDeleteMemberId] = useState<string | null>(null);

  // Direct PHP MCP token form
  const [tokMemberId, setTokMemberId] = useState<string>('');
  const [tokScope, setTokScope] = useState<'member' | 'admin'>('member');
  const [tokLabel, setTokLabel] = useState<string>('');
  const [tokAllowEmail, setTokAllowEmail] = useState<boolean>(false);
  const [tokAllowAgentUpgrade, setTokAllowAgentUpgrade] = useState<boolean>(false);
  const [tokExpiry, setTokExpiry] = useState<ExpiryPreset>('30d');
  const [creatingTok, setCreatingTok] = useState(false);
  const [newlyMintedToken, setNewlyMintedToken] = useState<{
    token: string;
    scope: string;
    memberId: string | null;
    expiresAt: string | null;
    allowAgentUpgrade: boolean;
  } | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const directMcpUrl = activeHost?.endpointUrl
    ? deriveDirectMcpUrl(activeHost.endpointUrl)
    : 'https://applh.com/mcp';

  const proxyCall = useHostProxy(activeHost?.id, token, {
    missingHostMessage: 'No active host selected.',
  });

  const loadData = useCallback(async () => {
    if (!activeHost) return;
    setLoading(true);
    setError(null);
    try {
      const [mbrRes, tokRes] = await Promise.all([
        proxyCall('members.list', {}),
        proxyCall('tokens.list', {}),
      ]);

      if (!mbrRes.ok) {
        setMembers([]);
        setError(mbrRes.error || 'Could not load members from PHP agent.');
      } else {
        setMembers((mbrRes.data?.members as MemberRecord[]) || []);
      }

      if (tokRes.ok) {
        setPhpTokens((tokRes.data?.tokens as PhpMcpTokenRecord[]) || []);
      } else {
        setPhpTokens([]);
      }
    } catch {
      setError('Network error while contacting PHP agent.');
    } finally {
      setLoading(false);
    }
  }, [activeHost, proxyCall]);

  useEffect(() => {
    if (!activeHost?.id) return;
    let cancelled = false;
    (async () => {
      try {
        const [mbrRes, tokRes] = await Promise.all([
          proxyCall('members.list', {}),
          proxyCall('tokens.list', {}),
        ]);
        if (cancelled) return;
        if (!mbrRes.ok) {
          setMembers([]);
          setError(mbrRes.error || 'Could not load members from PHP agent.');
        } else {
          setError(null);
          setMembers((mbrRes.data?.members as MemberRecord[]) || []);
        }
        if (tokRes.ok) {
          setPhpTokens((tokRes.data?.tokens as PhpMcpTokenRecord[]) || []);
        } else {
          setPhpTokens([]);
        }
      } catch {
        if (!cancelled) {
          setError('Network error while contacting PHP agent.');
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [activeHost?.id, proxyCall]);

  const filteredMembers = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return members.filter((m) => {
      if (statusFilter !== 'all' && m.status !== statusFilter) return false;
      if (!q) return true;
      return (
        m.id.toLowerCase().includes(q) ||
        m.name.toLowerCase().includes(q) ||
        m.email.toLowerCase().includes(q)
      );
    });
  }, [members, searchQuery, statusFilter]);

  async function copyText(id: string, value: string) {
    await navigator.clipboard.writeText(value);
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 1800);
  }

  async function handleCreateMember(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setCreating(true);
    try {
      const payload: Record<string, unknown> = {
        name: newName.trim(),
        email: newEmail.trim(),
        role: newRole,
        quota_mb: Number(newQuotaMb) || 25,
        ...(newRole === 'admin' ? buildExpiryPayload(newAdminExpiry) : {}),
      };
      if (newId.trim()) payload.id = newId.trim().toLowerCase();

      const res = await proxyCall('members.create', payload);
      if (!res.ok) {
        setError(res.error || 'Could not create member.');
        return;
      }

      setNotice(
        `Provisioned member "${String(res.data?.id || newName)}" with main.sqlite and workspace.zip.`
      );
      setNewName('');
      setNewEmail('');
      setNewId('');
      setNewQuotaMb('25');
      setShowCreate(false);
      await loadData();
    } catch {
      setError('Network error while creating member.');
    } finally {
      setCreating(false);
    }
  }

  async function handleGrantAdmin(memberId: string) {
    setError(null);
    setNotice(null);
    const res = await proxyCall('members.grant_admin', {
      member_id: memberId,
      ...buildExpiryPayload(grantAdminExpiry),
    });
    if (!res.ok) {
      setError(res.error || 'Could not grant admin role (upgrade PHP agent if needed).');
      return;
    }
    setGrantingMemberId(null);
    const exp = res.data?.role_expires_at ? ` until ${formatShortTime(String(res.data.role_expires_at))}` : ' (permanent)';
    setNotice(`Granted admin role to "${memberId}"${exp}.`);
    await loadData();
  }

  async function handleRevokeAdmin(memberId: string) {
    setError(null);
    setNotice(null);
    const res = await proxyCall('members.revoke_admin', { member_id: memberId });
    if (!res.ok) {
      setError(res.error || 'Could not revoke admin role.');
      return;
    }
    setNotice(`Revoked admin role for "${memberId}" and invalidated their active admin MCP tokens.`);
    await loadData();
  }

  async function handleToggleStatus(member: MemberRecord) {
    setError(null);
    setNotice(null);
    const nextStatus = member.status === 'active' ? 'suspended' : 'active';
    const res = await proxyCall('members.update', {
      member_id: member.id,
      status: nextStatus,
    });
    if (!res.ok) {
      setError(res.error || 'Could not update member status.');
      return;
    }
    setNotice(`Member "${member.id}" is now ${nextStatus}.`);
    await loadData();
  }

  async function handleSaveQuota(memberId: string) {
    setError(null);
    setNotice(null);
    const res = await proxyCall('members.update', {
      member_id: memberId,
      quota_mb: Number(editQuotaMb) || 25,
    });
    if (!res.ok) {
      setError(res.error || 'Could not update quota.');
      return;
    }
    setEditingMemberId(null);
    setNotice(`Updated storage quota for "${memberId}" to ${editQuotaMb} MB.`);
    await loadData();
  }

  async function handleDeleteMember(member: MemberRecord) {
    setError(null);
    setNotice(null);
    const res = await proxyCall('members.delete', {
      member_id: member.id,
      purge_workspace: true,
    });
    if (!res.ok) {
      setError(res.error || 'Could not delete member.');
      return;
    }
    setConfirmDeleteMemberId(null);
    setNotice(`Deleted member "${member.id}", revoked their tokens, and purged workspace files.`);
    await loadData();
  }

  async function handleMintPhpToken(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setCreatingTok(true);
    try {
      const targetMemberId =
        tokScope === 'member' ? tokMemberId || members[0]?.id || '' : tokMemberId;
      if (tokScope === 'member' && !targetMemberId) {
        setError('Create or select a member first to issue a member-scoped PHP MCP token.');
        return;
      }

      const payload: Record<string, unknown> = {
        scope: tokScope,
        label: tokLabel.trim() || undefined,
        allow_email: tokScope === 'admin' ? true : tokAllowEmail,
        ...buildExpiryPayload(tokExpiry),
      };
      if (tokScope === 'admin' && tokAllowAgentUpgrade) {
        payload.policy = { allow_agent_upgrade: true };
      }
      if (targetMemberId) {
        payload.member_id = targetMemberId;
      }

      const res = await proxyCall('tokens.create', payload);
      if (!res.ok || !res.data?.token) {
        setError(res.error || 'Could not create PHP MCP token (run Upgrade Agent on this host first).');
        return;
      }

      const mintedPolicy =
        res.data.policy && typeof res.data.policy === 'object'
          ? (res.data.policy as Record<string, unknown>)
          : null;
      setNewlyMintedToken({
        token: String(res.data.token),
        scope: String(res.data.scope || tokScope),
        memberId: (res.data.member_id as string | null) ?? null,
        expiresAt: (res.data.expires_at as string | null) ?? null,
        allowAgentUpgrade: mintedPolicy?.allow_agent_upgrade === true,
      });
      setTokLabel('');
      setTokAllowAgentUpgrade(false);
      setNotice('Direct PHP MCP Bearer token created and stored hashed in members.sqlite.');
      await loadData();
    } catch {
      setError('Network error while creating PHP MCP token.');
    } finally {
      setCreatingTok(false);
    }
  }

  async function handleRevokePhpToken(tokenId: string) {
    setError(null);
    setNotice(null);
    const res = await proxyCall('tokens.revoke', { token_id: tokenId });
    if (!res.ok) {
      setError(res.error || 'Could not revoke PHP MCP token.');
      return;
    }
    setNotice(`Revoked PHP MCP token ${tokenId}.`);
    await loadData();
  }

  if (!activeHost) {
    return (
      <div className="bg-white border border-slate-200 rounded-xl p-10 text-center">
        <Users className="w-7 h-7 text-slate-400 mx-auto mb-3" />
        <h2 className="font-display text-base font-semibold text-slate-900">
          Select or register a PHP host first
        </h2>
        <p className="mt-1 text-sm text-slate-600 max-w-md mx-auto">
          Connect a PHP shared hosting target to manage members, grant expiring admin roles, and
          issue direct PHP <span className="font-mono text-xs">/mcp</span> Bearer tokens.
        </p>
        <button
          type="button"
          onClick={() => onNavigate('hosts')}
          className="mt-4 h-9 px-4 bg-blue-600 hover:bg-blue-700 text-white text-xs font-medium rounded-lg transition-colors whitespace-nowrap"
        >
          Go to PHP Hosts
        </button>
      </div>
    );
  }

  const activeCount = members.filter((m) => m.status === 'active').length;
  const totalUsedBytes = members.reduce((sum, m) => sum + (m.workspace?.total_bytes || 0), 0);

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-xl font-bold text-slate-900">
            Members &amp; Direct PHP MCP Tokens
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            SQLite-backed registry on <span className="font-medium text-slate-900">{activeHost.name}</span> ·{' '}
            <span className="font-mono tabular-nums">{activeCount}</span> active ·{' '}
            <span className="font-mono tabular-nums">{formatBytes(totalUsedBytes)}</span> used across workspaces.
          </p>
        </div>

        <div className="flex items-center gap-2 self-start">
          <button
            type="button"
            onClick={() => void loadData()}
            disabled={loading}
            className="h-9 px-3 bg-white hover:bg-slate-50 border border-slate-300 text-slate-700 text-xs font-medium rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Reload</span>
          </button>
          <button
            type="button"
            onClick={() => setShowCreate((prev) => !prev)}
            className="h-9 px-3.5 bg-blue-600 hover:bg-blue-700 text-white text-xs font-medium rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>{showCreate ? 'Close Form' : 'New Member'}</span>
          </button>
        </div>
      </div>

      {error && (
        <div className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-4 py-3">
          {error}
        </div>
      )}

      {notice && (
        <div className="text-xs text-green-800 bg-green-50 border border-green-200 rounded-lg px-4 py-3">
          {notice}
        </div>
      )}

      {showCreate && (
        <section className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="pb-3 mb-4 border-b border-slate-200">
            <h2 className="font-display text-sm font-semibold text-slate-900">
              Create Member &amp; Provision Virtual Workspace
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Automatically initializes <span className="font-mono">main.sqlite</span> and{' '}
              <span className="font-mono">workspace.zip</span> inside private storage outside public/.
            </p>
          </div>

          <form onSubmit={handleCreateMember} className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3 items-end">
            <div>
              <label htmlFor="mbr-name" className="block text-xs font-medium text-slate-700 mb-1">
                Display Name
              </label>
              <input
                id="mbr-name"
                type="text"
                required
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="Ada Lovelace"
                className="w-full h-9 px-3 text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-blue-600"
              />
            </div>

            <div>
              <label htmlFor="mbr-email" className="block text-xs font-medium text-slate-700 mb-1">
                Email Address
              </label>
              <input
                id="mbr-email"
                type="email"
                required
                value={newEmail}
                onChange={(e) => setNewEmail(e.target.value)}
                placeholder="ada@example.com"
                className="w-full h-9 px-3 text-xs font-mono bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-blue-600"
              />
            </div>

            <div>
              <label htmlFor="mbr-id" className="block text-xs font-medium text-slate-700 mb-1">
                Member ID (optional)
              </label>
              <input
                id="mbr-id"
                type="text"
                value={newId}
                onChange={(e) => setNewId(e.target.value)}
                placeholder="ada-dev (auto if blank)"
                className="w-full h-9 px-3 text-xs font-mono bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-blue-600"
              />
            </div>

            <div>
              <label htmlFor="mbr-role" className="block text-xs font-medium text-slate-700 mb-1">
                Role
              </label>
              <select
                id="mbr-role"
                value={newRole}
                onChange={(e) => setNewRole(e.target.value as 'member' | 'admin')}
                className="w-full h-9 px-2.5 text-xs bg-white border border-slate-300 rounded-lg"
              >
                <option value="member">Member</option>
                <option value="admin">Admin</option>
              </select>
            </div>

            {newRole === 'admin' ? (
              <div>
                <label htmlFor="mbr-admin-exp" className="block text-xs font-medium text-slate-700 mb-1">
                  Admin Expires
                </label>
                <select
                  id="mbr-admin-exp"
                  value={newAdminExpiry}
                  onChange={(e) => setNewAdminExpiry(e.target.value as ExpiryPreset)}
                  className="w-full h-9 px-2.5 text-xs bg-white border border-slate-300 rounded-lg"
                >
                  <option value="24h">24 hours</option>
                  <option value="7d">7 days</option>
                  <option value="30d">30 days</option>
                  <option value="none">Permanent</option>
                </select>
              </div>
            ) : (
              <div>
                <label htmlFor="mbr-quota" className="block text-xs font-medium text-slate-700 mb-1">
                  Quota (MB)
                </label>
                <input
                  id="mbr-quota"
                  type="number"
                  min={1}
                  max={250}
                  value={newQuotaMb}
                  onChange={(e) => setNewQuotaMb(e.target.value)}
                  className="w-full h-9 px-2.5 text-xs font-mono tabular-nums bg-white border border-slate-300 rounded-lg"
                />
              </div>
            )}

            <button
              type="submit"
              disabled={creating}
              className="h-9 px-4 bg-blue-600 hover:bg-blue-700 disabled:bg-blue-400 text-white text-xs font-medium rounded-lg whitespace-nowrap"
            >
              {creating ? 'Creating...' : 'Create Member'}
            </button>
          </form>
        </section>
      )}

      {/* Members Table */}
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="relative flex-1 max-w-sm">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search by ID, name, or email..."
              className="w-full h-9 pl-8 pr-3 text-xs bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:bg-white focus:border-blue-600"
            />
          </div>

          <div className="inline-flex items-center p-0.5 bg-slate-100 rounded-lg self-start">
            {(['all', 'active', 'suspended'] as const).map((st) => (
              <button
                key={st}
                type="button"
                onClick={() => setStatusFilter(st)}
                className={`px-3 py-1 text-xs font-medium rounded-md capitalize whitespace-nowrap ${
                  statusFilter === st
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {st}
              </button>
            ))}
          </div>
        </div>

        {loading && members.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-500">Loading members...</div>
        ) : filteredMembers.length === 0 ? (
          <div className="p-10 text-center">
            <p className="text-sm font-medium text-slate-800">
              {members.length === 0 ? 'No members registered on this host yet' : 'No matching members'}
            </p>
            <p className="mt-1 text-xs text-slate-500">
              {members.length === 0
                ? 'Create your first member to provision an isolated SQLite + ZIP workspace and issue direct PHP MCP tokens.'
                : 'Try adjusting your search query or status filter.'}
            </p>
            {members.length === 0 && (
              <button
                type="button"
                onClick={() => setShowCreate(true)}
                className="mt-4 h-9 px-3.5 bg-blue-600 hover:bg-blue-700 text-white text-xs font-medium rounded-lg whitespace-nowrap"
              >
                Create First Member
              </button>
            )}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-slate-500">
                  <th className="py-2.5 px-5 font-medium">Member</th>
                  <th className="py-2.5 px-3 font-medium">Status &amp; Effective Role</th>
                  <th className="py-2.5 px-3 font-medium">Workspace Usage</th>
                  <th className="py-2.5 px-3 font-medium">Created</th>
                  <th className="py-2.5 px-5 font-medium text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredMembers.map((member) => {
                  const ws = member.workspace;
                  const quotaMb = Math.max(1, Math.round(member.quota_bytes / (1024 * 1024)));
                  const isEditing = editingMemberId === member.id;
                  const isGranting = grantingMemberId === member.id;
                  const effectiveRole = member.effective_role ?? member.role;
                  return (
                    <tr key={member.id} className="hover:bg-slate-50/60">
                      <td className="py-3 px-5">
                        <div className="font-medium text-slate-900">{member.name}</div>
                        <div className="font-mono text-slate-500">
                          {member.id} · {member.email}
                        </div>
                      </td>
                      <td className="py-3 px-3 whitespace-nowrap">
                        <div>
                          <span
                            className={
                              member.status === 'active'
                                ? 'text-green-700 font-medium'
                                : 'text-red-700 font-medium'
                            }
                          >
                            {member.status === 'active' ? 'Active' : 'Suspended'}
                          </span>
                          <span className="text-slate-400"> · </span>
                          <span
                            className={
                              effectiveRole === 'admin'
                                ? 'text-blue-700 font-medium capitalize'
                                : 'text-slate-600 capitalize'
                            }
                          >
                            {effectiveRole}
                          </span>
                        </div>
                        {effectiveRole === 'admin' && (
                          <div className="text-[11px] font-mono text-slate-500 mt-0.5">
                            {member.role_expires_at
                              ? `exp ${formatShortTime(member.role_expires_at)}`
                              : 'permanent admin'}
                          </div>
                        )}
                        {member.role_expired && (
                          <div className="text-[11px] text-amber-700 mt-0.5">
                            admin expired (reverted to member)
                          </div>
                        )}
                        {isGranting && (
                          <div className="mt-2 flex items-center gap-1.5">
                            <select
                              value={grantAdminExpiry}
                              onChange={(e) => setGrantAdminExpiry(e.target.value as ExpiryPreset)}
                              className="h-7 px-2 text-[11px] bg-white border border-slate-300 rounded"
                            >
                              <option value="24h">24h</option>
                              <option value="7d">7d</option>
                              <option value="30d">30d</option>
                              <option value="none">Permanent</option>
                            </select>
                            <button
                              type="button"
                              onClick={() => void handleGrantAdmin(member.id)}
                              className="h-7 px-2 bg-blue-600 text-white rounded text-[11px] font-medium"
                            >
                              Grant
                            </button>
                            <button
                              type="button"
                              onClick={() => setGrantingMemberId(null)}
                              className="h-7 px-1.5 text-slate-500 hover:text-slate-800 text-[11px]"
                            >
                              Cancel
                            </button>
                          </div>
                        )}
                      </td>
                      <td className="py-3 px-3 whitespace-nowrap">
                        {isEditing ? (
                          <div className="flex items-center gap-1.5">
                            <input
                              type="number"
                              min={1}
                              max={250}
                              value={editQuotaMb}
                              onChange={(e) => setEditQuotaMb(e.target.value)}
                              className="w-16 h-7 px-2 font-mono text-xs border border-slate-300 rounded"
                            />
                            <span className="text-slate-500">MB</span>
                            <button
                              type="button"
                              onClick={() => void handleSaveQuota(member.id)}
                              className="h-7 px-2 bg-blue-600 text-white rounded text-[11px] font-medium"
                            >
                              Save
                            </button>
                            <button
                              type="button"
                              onClick={() => setEditingMemberId(null)}
                              className="h-7 px-2 text-slate-500 hover:text-slate-800 text-[11px]"
                            >
                              Cancel
                            </button>
                          </div>
                        ) : (
                          <div>
                            <div className="font-mono tabular-nums text-slate-800">
                              {formatBytes(ws?.total_bytes ?? 0)} / {quotaMb} MB{' '}
                              <button
                                type="button"
                                onClick={() => {
                                  setEditingMemberId(member.id);
                                  setEditQuotaMb(String(quotaMb));
                                }}
                                className="text-blue-700 hover:underline font-sans ml-1"
                              >
                                Edit
                              </button>
                            </div>
                            <div className="font-mono tabular-nums text-slate-500">
                              {ws?.db_count ?? 0} DBs · {ws?.vfs_entries ?? 0} ZIP files
                            </div>
                          </div>
                        )}
                      </td>
                      <td className="py-3 px-3 font-mono tabular-nums text-slate-500 whitespace-nowrap">
                        {formatShortTime(member.created_at)}
                      </td>
                      <td className="py-3 px-5 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => onOpenWorkspace(member.id)}
                            className="h-8 px-2.5 bg-slate-100 hover:bg-slate-200 text-slate-800 rounded-md font-medium inline-flex items-center gap-1"
                          >
                            <FolderArchive className="w-3.5 h-3.5 text-blue-600" />
                            <span>Workspace</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setTokMemberId(member.id);
                              setTokScope(effectiveRole === 'admin' ? 'admin' : 'member');
                              setTokLabel(`${member.name} MCP`);
                            }}
                            title="Prepare a direct PHP /mcp Bearer token for this member"
                            className="h-8 px-2.5 bg-white hover:bg-slate-50 border border-slate-300 text-slate-700 rounded-md font-medium inline-flex items-center gap-1"
                          >
                            <KeyRound className="w-3.5 h-3.5 text-slate-500" />
                            <span>PHP Token</span>
                          </button>
                          {effectiveRole === 'admin' ? (
                            <button
                              type="button"
                              onClick={() => void handleRevokeAdmin(member.id)}
                              title="Revoke admin role & invalidate admin tokens"
                              className="p-1.5 text-blue-700 hover:text-red-700 rounded"
                            >
                              <ShieldOff className="w-3.5 h-3.5" />
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setGrantingMemberId(member.id)}
                              title="Grant temporary or permanent admin role"
                              className="p-1.5 text-slate-500 hover:text-blue-700 rounded"
                            >
                              <ShieldCheck className="w-3.5 h-3.5" />
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => onIssueScopedToken(activeHost.id, member.id, member.name)}
                            title="Open Control Plane MCP Agents panel"
                            className="px-2 h-8 text-[11px] text-slate-500 hover:text-slate-900 rounded"
                          >
                            Proxy
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleToggleStatus(member)}
                            title={member.status === 'active' ? 'Suspend member' : 'Reactivate member'}
                            className="p-1.5 text-slate-500 hover:text-amber-700 rounded"
                          >
                            {member.status === 'active' ? (
                              <UserMinus className="w-3.5 h-3.5" />
                            ) : (
                              <UserCheck className="w-3.5 h-3.5 text-green-700" />
                            )}
                          </button>
                          {confirmDeleteMemberId === member.id ? (
                            <div className="inline-flex items-center gap-1">
                              <button
                                type="button"
                                onClick={() => void handleDeleteMember(member)}
                                className="h-7 px-2 bg-red-600 hover:bg-red-700 text-white text-[11px] font-medium rounded"
                              >
                                Delete &amp; Purge
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteMemberId(null)}
                                className="h-7 px-1.5 text-[11px] text-slate-500 hover:text-slate-900"
                              >
                                Cancel
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteMemberId(member.id)}
                              title="Delete member and purge workspace"
                              className="p-1.5 text-slate-400 hover:text-red-700 rounded"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Direct PHP /mcp Tokens (stored hashed on PHP server in members.sqlite) */}
      <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-3 border-b border-slate-200">
          <div>
            <h2 className="font-display text-sm font-semibold text-slate-900">
              Direct PHP <span className="font-mono">/mcp</span> Bearer Tokens
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Stored hashed in <span className="font-mono">storage/data/members.sqlite</span> on{' '}
              <span className="font-medium text-slate-700">{activeHost.name}</span>. Any standard MCP
              client only needs <span className="font-mono text-slate-800">{directMcpUrl}</span> + one valid token.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void copyText('direct-url', directMcpUrl)}
            className="h-8 px-3 bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-medium rounded-md inline-flex items-center gap-1.5 self-start whitespace-nowrap"
          >
            {copiedId === 'direct-url' ? (
              <Check className="w-3.5 h-3.5 text-green-700" />
            ) : (
              <Copy className="w-3.5 h-3.5" />
            )}
            <span>{copiedId === 'direct-url' ? 'Copied /mcp URL' : 'Copy /mcp URL'}</span>
          </button>
        </div>

        <form onSubmit={handleMintPhpToken} className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3 items-end">
          <div>
            <label htmlFor="php-tok-member" className="block text-xs font-medium text-slate-700 mb-1">
              Member
            </label>
            <select
              id="php-tok-member"
              value={tokMemberId}
              onChange={(e) => setTokMemberId(e.target.value)}
              className="w-full h-9 px-2.5 text-xs bg-white border border-slate-300 rounded-lg"
            >
              <option value="">
                {tokScope === 'admin' ? '(Host-wide admin token)' : 'Select member...'}
              </option>
              {members.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name} ({m.id} · {m.effective_role ?? m.role})
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="php-tok-scope" className="block text-xs font-medium text-slate-700 mb-1">
              Token Tier
            </label>
            <select
              id="php-tok-scope"
              value={tokScope}
              onChange={(e) => {
                const nextScope = e.target.value as 'member' | 'admin';
                setTokScope(nextScope);
                if (nextScope !== 'admin') {
                  setTokAllowAgentUpgrade(false);
                }
              }}
              className="w-full h-9 px-2.5 text-xs bg-white border border-slate-300 rounded-lg"
            >
              <option value="member">Member (workspace only)</option>
              <option value="admin">Admin (requires active admin role)</option>
            </select>
          </div>

          <div>
            <label htmlFor="php-tok-label" className="block text-xs font-medium text-slate-700 mb-1">
              Label
            </label>
            <input
              id="php-tok-label"
              type="text"
              value={tokLabel}
              onChange={(e) => setTokLabel(e.target.value)}
              placeholder="Cursor / Gemini CLI"
              className="w-full h-9 px-3 text-xs bg-white border border-slate-300 rounded-lg"
            />
          </div>

          <div>
            <label htmlFor="php-tok-exp" className="block text-xs font-medium text-slate-700 mb-1">
              Expiration
            </label>
            <select
              id="php-tok-exp"
              value={tokExpiry}
              onChange={(e) => setTokExpiry(e.target.value as ExpiryPreset)}
              className="w-full h-9 px-2.5 text-xs bg-white border border-slate-300 rounded-lg"
            >
              <option value="24h">24 hours</option>
              <option value="7d">7 days</option>
              <option value="30d">30 days</option>
              <option value="90d">90 days</option>
              <option value="none">No expiration</option>
            </select>
          </div>

          <div className="flex flex-col gap-1 justify-center">
            <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={tokScope === 'admin' ? true : tokAllowEmail}
                disabled={tokScope === 'admin'}
                onChange={(e) => setTokAllowEmail(e.target.checked)}
                className="w-3.5 h-3.5 rounded border-slate-300 text-blue-600"
              />
              <span>Allow email</span>
            </label>
            <label
              className={`inline-flex items-center gap-2 text-xs cursor-pointer ${
                tokScope === 'admin' ? 'text-slate-700' : 'text-slate-400 cursor-not-allowed'
              }`}
              title="Grants papihost_agent_upgrade and papihost_agent_rollback on admin-scoped Direct PHP /mcp tokens"
            >
              <input
                type="checkbox"
                checked={tokScope === 'admin' ? tokAllowAgentUpgrade : false}
                disabled={tokScope !== 'admin'}
                onChange={(e) => setTokAllowAgentUpgrade(e.target.checked)}
                className="w-3.5 h-3.5 rounded border-slate-300 text-blue-600"
              />
              <span>Allow agent self-upgrade</span>
            </label>
          </div>

          <button
            type="submit"
            disabled={creatingTok}
            className="h-9 px-4 bg-blue-600 hover:bg-blue-700 disabled:bg-blue-400 text-white text-xs font-medium rounded-lg whitespace-nowrap"
          >
            {creatingTok ? 'Minting...' : 'Mint PHP Token'}
          </button>
        </form>

        {newlyMintedToken && (
          <div className="bg-slate-50 border border-blue-200 rounded-lg p-4 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <div className="text-xs font-semibold text-slate-900">
                Copy this Direct PHP MCP token now (shown once)
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void copyText('new-tok', newlyMintedToken.token)}
                  className="h-7 px-2.5 bg-blue-600 hover:bg-blue-700 text-white text-[11px] font-medium rounded inline-flex items-center gap-1"
                >
                  {copiedId === 'new-tok' ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                  <span>{copiedId === 'new-tok' ? 'Copied Token' : 'Copy Token'}</span>
                </button>
                <button
                  type="button"
                  onClick={() =>
                    void copyText(
                      'new-cfg',
                      JSON.stringify(
                        {
                          mcpServers: {
                            [newlyMintedToken.memberId || 'applh']: {
                              url: directMcpUrl,
                              transport: 'streamable-http',
                              headers: {
                                Authorization: `Bearer ${newlyMintedToken.token}`,
                              },
                            },
                          },
                        },
                        null,
                        2
                      )
                    )
                  }
                  className="h-7 px-2.5 bg-white hover:bg-slate-100 border border-slate-300 text-slate-800 text-[11px] font-medium rounded inline-flex items-center gap-1"
                >
                  {copiedId === 'new-cfg' ? <Check className="w-3 h-3 text-green-700" /> : <Copy className="w-3 h-3" />}
                  <span>{copiedId === 'new-cfg' ? 'Copied mcp.json' : 'Copy mcp.json'}</span>
                </button>
              </div>
            </div>
            <div className="font-mono text-xs bg-white border border-slate-200 rounded px-3 py-2 text-slate-900 break-all">
              {newlyMintedToken.token}
            </div>
            <div className="text-[11px] text-slate-600 font-mono">
              URL: {directMcpUrl} · Tier: {newlyMintedToken.scope}
              {newlyMintedToken.allowAgentUpgrade ? ' · Self-Upgrade Enabled' : ''}
              {newlyMintedToken.memberId ? ` · Member: ${newlyMintedToken.memberId}` : ''}
              {newlyMintedToken.expiresAt ? ` · Expires: ${formatShortTime(newlyMintedToken.expiresAt)}` : ' · No expiration'}
            </div>
          </div>
        )}

        {phpTokens.length > 0 && (
          <div className="overflow-x-auto border border-slate-200 rounded-lg">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-slate-500">
                  <th className="py-2 px-3 font-medium">Token</th>
                  <th className="py-2 px-3 font-medium">Tier &amp; Member</th>
                  <th className="py-2 px-3 font-medium">Expiration</th>
                  <th className="py-2 px-3 font-medium">Last Used</th>
                  <th className="py-2 px-3 font-medium text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {phpTokens.map((tok) => (
                  <tr key={tok.id} className="hover:bg-slate-50/60">
                    <td className="py-2.5 px-3">
                      <div className="font-medium text-slate-900">{tok.label}</div>
                      <div className="font-mono text-[11px] text-slate-500">
                        {tok.prefix} · {tok.id}
                      </div>
                    </td>
                    <td className="py-2.5 px-3 whitespace-nowrap">
                      <span
                        className={
                          tok.scope === 'admin'
                            ? 'text-blue-700 font-medium capitalize'
                            : 'text-slate-700 font-medium capitalize'
                        }
                      >
                        {tok.scope}
                      </span>
                      {tok.policy?.allow_agent_upgrade && (
                        <span className="ml-1.5 inline-block px-1.5 py-0.5 text-[10px] font-mono font-medium bg-amber-50 text-amber-800 border border-amber-200 rounded">
                          self-upgrade
                        </span>
                      )}
                      {tok.member_id && (
                        <span className="font-mono text-slate-500"> · {tok.member_id}</span>
                      )}
                    </td>
                    <td className="py-2.5 px-3 font-mono text-[11px] whitespace-nowrap">
                      {tok.expired ? (
                        <span className="text-red-700">Expired ({formatShortTime(tok.expires_at ?? undefined)})</span>
                      ) : tok.expires_at ? (
                        <span className="text-slate-600">{formatShortTime(tok.expires_at)}</span>
                      ) : (
                        <span className="text-slate-500">Never</span>
                      )}
                    </td>
                    <td className="py-2.5 px-3 font-mono text-[11px] text-slate-500 whitespace-nowrap">
                      {tok.last_used_at ? formatShortTime(tok.last_used_at) : 'Never'}
                    </td>
                    <td className="py-2.5 px-3 text-right whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => void handleRevokePhpToken(tok.id)}
                        className="h-7 px-2.5 text-[11px] text-red-700 hover:bg-red-50 border border-red-200 rounded font-medium"
                      >
                        Revoke
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
