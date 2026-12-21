'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  FolderArchive,
  KeyRound,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  UserCheck,
  UserMinus,
  Users,
} from 'lucide-react';
import type { HostItem, MemberRecord, NavSection } from './types';
import { formatBytes, formatShortTime } from './types';

interface MembersPanelProps {
  token: string;
  activeHost: HostItem | null;
  onNavigate: (section: NavSection) => void;
  onOpenWorkspace: (memberId: string) => void;
  onIssueScopedToken: (hostId: string, memberId: string, memberName: string) => void;
}

export default function MembersPanel({
  token,
  activeHost,
  onNavigate,
  onOpenWorkspace,
  onIssueScopedToken,
}: MembersPanelProps) {
  const [members, setMembers] = useState<MemberRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Filters
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'suspended'>('all');

  // Create form
  const [showCreate, setShowCreate] = useState(false);
  const [newName, setNewName] = useState('');
  const [newEmail, setNewEmail] = useState('');
  const [newId, setNewId] = useState('');
  const [newRole, setNewRole] = useState<'member' | 'admin'>('member');
  const [newQuotaMb, setNewQuotaMb] = useState('25');
  const [creating, setCreating] = useState(false);

  // Inline quota edit
  const [editingMemberId, setEditingMemberId] = useState<string | null>(null);
  const [editQuotaMb, setEditQuotaMb] = useState('25');

  const proxyCall = useCallback(
    async (action: string, payload: Record<string, unknown> = {}) => {
      if (!activeHost) return { ok: false, error: 'No active host selected.' };
      const res = await fetch(`/api/hosts/${encodeURIComponent(activeHost.id)}/proxy`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ action, payload }),
      });
      return res.json();
    },
    [activeHost, token]
  );

  const loadMembers = useCallback(async () => {
    if (!activeHost) return;
    setLoading(true);
    setError(null);
    try {
      const res = await proxyCall('members.list', {});
      if (!res.ok) {
        setMembers([]);
        setError(res.error || 'Could not load members from PHP agent.');
        return;
      }
      setMembers((res.data?.members as MemberRecord[]) || []);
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
        const res = await proxyCall('members.list', {});
        if (cancelled) return;
        if (!res.ok) {
          setMembers([]);
          setError(res.error || 'Could not load members from PHP agent.');
          return;
        }
        setError(null);
        setMembers((res.data?.members as MemberRecord[]) || []);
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
      await loadMembers();
    } catch {
      setError('Network error while creating member.');
    } finally {
      setCreating(false);
    }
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
    await loadMembers();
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
    await loadMembers();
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
    setNotice(`Deleted member "${member.id}" and purged isolated workspace files.`);
    await loadMembers();
  }

  if (!activeHost) {
    return (
      <div className="bg-white border border-slate-200 rounded-xl p-10 text-center">
        <Users className="w-7 h-7 text-slate-400 mx-auto mb-3" />
        <h2 className="font-display text-base font-semibold text-slate-900">
          Select or register a PHP host first
        </h2>
        <p className="mt-1 text-sm text-slate-600 max-w-md mx-auto">
          Connect a PHP shared hosting target to manage members, provision isolated virtual
          workspaces, and issue per-member scoped MCP tokens.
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
          <h1 className="font-display text-xl font-bold text-slate-900">Members</h1>
          <p className="mt-1 text-sm text-slate-600">
            SQLite-backed member registry on <span className="font-medium text-slate-900">{activeHost.name}</span> ·{' '}
            <span className="font-mono tabular-nums">{activeCount}</span> active ·{' '}
            <span className="font-mono tabular-nums">{formatBytes(totalUsedBytes)}</span> used across workspaces.
          </p>
        </div>

        <div className="flex items-center gap-2 self-start">
          <button
            type="button"
            onClick={() => void loadMembers()}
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

          <form onSubmit={handleCreateMember} className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 items-end">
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

            <div className="grid grid-cols-2 gap-2">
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
            </div>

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

      {/* Search & Status Filter Bar + Members Table */}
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
                ? 'Create your first member to provision an isolated SQLite + ZIP virtual workspace.'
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
                  <th className="py-2.5 px-3 font-medium">Status &amp; Role</th>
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
                  return (
                    <tr key={member.id} className="hover:bg-slate-50/60">
                      <td className="py-3 px-5">
                        <div className="font-medium text-slate-900">{member.name}</div>
                        <div className="font-mono text-slate-500">
                          {member.id} · {member.email}
                        </div>
                      </td>
                      <td className="py-3 px-3 whitespace-nowrap">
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
                        <span className="text-slate-600 capitalize">{member.role}</span>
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
                        <div className="inline-flex items-center gap-2">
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
                            onClick={() => onIssueScopedToken(activeHost.id, member.id, member.name)}
                            className="h-8 px-2.5 bg-white hover:bg-slate-50 border border-slate-300 text-slate-700 rounded-md font-medium inline-flex items-center gap-1"
                          >
                            <KeyRound className="w-3.5 h-3.5 text-slate-500" />
                            <span>Token</span>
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
                          <button
                            type="button"
                            onClick={() => void handleDeleteMember(member)}
                            title="Delete member and purge workspace"
                            className="p-1.5 text-slate-400 hover:text-red-700 rounded"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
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
    </div>
  );
}
