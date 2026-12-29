'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams, useSelectedLayoutSegment } from 'next/navigation';
import {
  BookMarked,
  BookOpen,
  Check,
  ClipboardList,
  Code2,
  Database,
  Film,
  FolderArchive,
  FolderCode,
  Globe,
  Layers,
  LayoutDashboard,
  Link2,
  LogOut,
  Mail,
  Menu,
  Plug,
  Puzzle,
  Server,
  Users,
  X,
} from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import {
  buildConsoleUrl,
  CONSOLE_SECTION_META,
  isValidSectionTab,
  parseConsoleSection,
} from '@/lib/consoleRoutes';
import DomainFormsPanel from '@/components/forms/DomainFormsPanel';
import PublishedMediaPlayer from '@/components/media/PublishedMediaPlayer';
import PluginsPanel from '@/components/plugins/PluginsPanel';
import ScalingDocsView from '@/components/scaling/ScalingDocsView';
import AgentHubPanel from './AgentHubPanel';
import AuthGate from './AuthGate';
import DatabaseLogsPanel from './DatabaseLogsPanel';
import DomainsPanel from './DomainsPanel';
import EmailsPanel from './EmailsPanel';
import FilesDeployPanel from './FilesDeployPanel';
import HostsPanel from './HostsPanel';
import McpAgentsPanel from './McpAgentsPanel';
import McpDocsPanel from './McpDocsPanel';
import MembersPanel from './MembersPanel';
import OverviewPanel from './OverviewPanel';
import PhpSrcPanel from './PhpSrcPanel';
import WorkspacesPanel from './WorkspacesPanel';
import type {
  ActivityItem,
  AuthStatusResponse,
  HostItem,
  McpInspectorDraft,
  McpTokenItem,
  NavSection,
  PhpSrcFile,
} from './types';

const NAV_ITEMS: Array<{ id: NavSection; label: string; icon: React.ComponentType<{ className?: string }> }> = [
  { id: 'overview', label: 'Overview', icon: LayoutDashboard },
  { id: 'hosts', label: 'PHP Hosts', icon: Server },
  { id: 'domains', label: 'Domains', icon: Globe },
  { id: 'forms', label: 'Domain Forms', icon: ClipboardList },
  { id: 'plugins', label: 'Plugins', icon: Puzzle },
  { id: 'files', label: 'Files & Deploy', icon: FolderCode },
  { id: 'database', label: 'Database & Logs', icon: Database },
  { id: 'emails', label: 'Emails', icon: Mail },
  { id: 'members', label: 'Members', icon: Users },
  { id: 'workspaces', label: 'Workspaces', icon: FolderArchive },
  { id: 'media-player', label: 'Media Player', icon: Film },
  { id: 'php-src', label: 'PHP Agent (php-src)', icon: Code2 },
  { id: 'agent-hub', label: 'Agent Hub', icon: BookMarked },
  { id: 'mcp', label: 'MCP & AI Agents', icon: Plug },
  { id: 'mcp-docs', label: 'MCP Docs', icon: BookOpen },
  { id: 'scaling-docs', label: 'Scale & Plugins', icon: Layers },
];

const SECTION_TITLES: Record<NavSection, string> = {
  overview: 'Overview',
  hosts: 'PHP Hosts',
  domains: 'Domains',
  forms: 'Domain Forms & Builder',
  plugins: 'PHP Plugins (ZIP Ecosystem)',
  files: 'Files & Deploy',
  database: 'Database & Logs',
  emails: 'Emails',
  members: 'Members',
  workspaces: 'Virtual Workspaces',
  'media-player': 'Multimedia Player',
  'php-src': 'PHP Agent (php-src)',
  'agent-hub': 'Agent Hub (Standards & Roadmap)',
  mcp: 'MCP & AI Agents',
  'mcp-docs': 'PHP MCP Documentation',
  'scaling-docs': 'Scaling Use Cases & Missing Plugins',
};

export default function PapiHostApp() {
  const router = useRouter();
  const segment = useSelectedLayoutSegment();
  const searchParams = useSearchParams();

  const activeSection = parseConsoleSection(segment);
  const urlHostParam = searchParams.get('host')?.trim() || '';
  const urlTabParam = searchParams.get('tab')?.trim() || '';
  const urlMemberParam = searchParams.get('member')?.trim() || '';
  const urlDomainParam = searchParams.get('domain')?.trim() || '';
  const activeTabParam = isValidSectionTab(activeSection, urlTabParam) ? urlTabParam : undefined;

  const [authStatus, setAuthStatus] = useState<AuthStatusResponse | null>(null);
  const [sessionToken, setSessionToken] = useState<string | null>(null);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [copiedShortcut, setCopiedShortcut] = useState(false);

  const [hosts, setHosts] = useState<HostItem[]>([]);
  const [selectedHostId, setSelectedHostId] = useState<string>(urlHostParam);
  const [selectedWorkspaceMemberId, setSelectedWorkspaceMemberId] = useState<string>(urlMemberParam);
  const [selectedFormsDomain, setSelectedFormsDomain] = useState<string>(urlDomainParam);
  const urlHostRef = useRef<string>(urlHostParam);

  useEffect(() => {
    urlHostRef.current = urlHostParam;
  }, [urlHostParam]);

  const [mcpTokenDraft, setMcpTokenDraft] = useState<{
    hostId: string;
    memberId: string;
    label: string;
  } | null>(null);
  const [mcpInspectorDraft, setMcpInspectorDraft] = useState<McpInspectorDraft | null>(null);
  const [activity, setActivity] = useState<ActivityItem[]>([]);
  const [phpSrcFiles, setPhpSrcFiles] = useState<PhpSrcFile[]>([]);
  const [phpSrcTotalBytes, setPhpSrcTotalBytes] = useState<number>(0);
  const [mcpTokens, setMcpTokens] = useState<McpTokenItem[]>([]);
  const [envMcpActive, setEnvMcpActive] = useState<boolean>(false);
  const [directEnvMcpConfigured, setDirectEnvMcpConfigured] = useState<boolean>(false);
  const [directEnvMcpSource, setDirectEnvMcpSource] = useState<
    'PAPIHOST_MCP_TOKEN' | 'PAPIHOST_CONFIG.mcp' | null
  >(null);
  const [seoStatus, setSeoStatus] = useState<{
    enabled: boolean;
    source: string;
    envKey: string | null;
    envValue: string | null;
    overrideActive: boolean;
  } | null>(null);
  const [seoUpdating, setSeoUpdating] = useState(false);

  useEffect(() => {
    let active = true;
    fetch('/api/auth/status')
      .then((res) => res.json())
      .then((data: AuthStatusResponse) => {
        if (active) {
          setAuthStatus(data);
          if (data.directEnvMcpTokenConfigured) {
            setDirectEnvMcpConfigured(true);
            setDirectEnvMcpSource('PAPIHOST_MCP_TOKEN');
          }
        }
      })
      .catch(() => {
        if (active) {
          setAuthStatus({
            ok: false,
            authenticated: false,
            mode: 'bootstrap_required',
            envPasscodeActive: false,
            envMcpTokenConfigured: false,
          });
        }
      });
    return () => {
      active = false;
    };
  }, []);

  const refreshHosts = useCallback(async () => {
    if (!sessionToken) return;
    const res = await fetch('/api/hosts', {
      headers: { Authorization: `Bearer ${sessionToken}` },
    });
    if (res.status === 401) {
      setSessionToken(null);
      return;
    }
    const data = await res.json();
    if (data.ok) {
      const nextHosts = (data.hosts as HostItem[]) || [];
      setHosts(nextHosts);
      setActivity((data.activity as ActivityItem[]) || []);
      setSelectedHostId((current) => {
        const requested = urlHostRef.current;
        if (requested && nextHosts.some((h) => h.id === requested)) return requested;
        if (current && nextHosts.some((h) => h.id === current)) return current;
        return nextHosts[0]?.id || '';
      });
    }
  }, [sessionToken]);

  const refreshMcpTokens = useCallback(async () => {
    if (!sessionToken) return;
    const res = await fetch('/api/mcp-tokens', {
      headers: { Authorization: `Bearer ${sessionToken}` },
    });
    if (res.status === 401) {
      setSessionToken(null);
      return;
    }
    const data = await res.json();
    if (data.ok) {
      setMcpTokens((data.tokens as McpTokenItem[]) || []);
      setEnvMcpActive(Boolean(data.envTokenActive));
    }
  }, [sessionToken]);

  useEffect(() => {
    if (!sessionToken) return;
    let cancelled = false;
    const headers = { Authorization: `Bearer ${sessionToken}` };

    Promise.all([
      fetch('/api/hosts', { headers }).then((r) =>
        r.status === 401 ? { unauthorized: true } : r.json()
      ),
      fetch('/api/php-src', { headers }).then((r) => r.json()),
      fetch('/api/mcp-tokens', { headers }).then((r) => r.json()),
      fetch('/api/seo', { headers }).then((r) => r.json()),
      fetch('/api/mcp/direct', { headers }).then((r) => r.json()).catch(() => null),
    ])
      .then(([hostsData, srcData, tokensData, seoData, directMcpData]) => {
        if (cancelled) return;
        if (hostsData?.unauthorized) {
          setSessionToken(null);
          return;
        }
        if (hostsData?.ok) {
          const nextHosts = (hostsData.hosts as HostItem[]) || [];
          setHosts(nextHosts);
          setActivity((hostsData.activity as ActivityItem[]) || []);
          setSelectedHostId((current) => {
            const requested = urlHostRef.current;
            if (requested && nextHosts.some((h) => h.id === requested)) return requested;
            if (current && nextHosts.some((h) => h.id === current)) return current;
            return nextHosts[0]?.id || '';
          });
        }
        if (srcData?.ok) {
          setPhpSrcFiles((srcData.files as PhpSrcFile[]) || []);
          setPhpSrcTotalBytes(Number(srcData.totalBytes || 0));
        }
        if (tokensData?.ok) {
          setMcpTokens((tokensData.tokens as McpTokenItem[]) || []);
          setEnvMcpActive(Boolean(tokensData.envTokenActive));
        }
        if (seoData?.ok && seoData.seo) {
          setSeoStatus(seoData.seo);
        }
        if (directMcpData?.ok) {
          setDirectEnvMcpConfigured(Boolean(directMcpData.directEnvTokenConfigured));
          setDirectEnvMcpSource(directMcpData.activeEnvSource ?? null);
        }
      })
      .catch(() => {
        // Ignore transient startup network errors
      });

    return () => {
      cancelled = true;
    };
  }, [sessionToken]);

  const handleUpdateSeoSwitch = useCallback(
    async (enabled: boolean | null) => {
      if (!sessionToken) return;
      setSeoUpdating(true);
      try {
        const res = await fetch('/api/seo', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${sessionToken}`,
          },
          body: JSON.stringify({ enabled }),
        });
        const data = await res.json();
        if (data?.ok && data.seo) {
          setSeoStatus(data.seo);
        }
      } finally {
        setSeoUpdating(false);
      }
    },
    [sessionToken]
  );

  const activeHost =
    (urlHostParam ? hosts.find((h) => h.id === urlHostParam) : null) ||
    hosts.find((h) => h.id === selectedHostId) ||
    hosts[0] ||
    null;
  const effectiveWorkspaceMemberId = urlMemberParam || selectedWorkspaceMemberId;
  const effectiveFormsDomain = urlDomainParam || selectedFormsDomain;

  // Include ?host= in generated URLs only when explicitly present or when switching between multiple hosts.
  const stickyHostParam = useMemo(() => {
    if (!activeHost) return urlHostParam || undefined;
    if (hosts.length > 1 && activeHost.id !== hosts[0]?.id) return activeHost.id;
    if (urlHostParam && urlHostParam === activeHost.id) return activeHost.id;
    return undefined;
  }, [activeHost, hosts, urlHostParam]);

  const currentUrl = useMemo(
    () =>
      buildConsoleUrl(activeSection, {
        host: stickyHostParam,
        tab: activeTabParam,
        member:
          activeSection === 'workspaces' || activeSection === 'media-player'
            ? effectiveWorkspaceMemberId || undefined
            : undefined,
        domain: activeSection === 'forms' ? effectiveFormsDomain || undefined : undefined,
      }),
    [
      activeSection,
      stickyHostParam,
      activeTabParam,
      effectiveWorkspaceMemberId,
      effectiveFormsDomain,
    ]
  );

  const handleNavigate = useCallback(
    (
      section: NavSection,
      options?: { host?: string; tab?: string; member?: string; domain?: string }
    ) => {
      setMobileMenuOpen(false);
      const nextUrl = buildConsoleUrl(section, {
        host: options?.host ?? stickyHostParam,
        tab: options?.tab,
        member: options?.member,
        domain: options?.domain,
      });
      router.push(nextUrl);
    },
    [router, stickyHostParam]
  );

  const handleSelectHostAndNavigate = useCallback(
    (hostId: string, section: NavSection) => {
      setSelectedHostId(hostId);
      setMobileMenuOpen(false);
      const hostParam = hosts.length > 1 && hostId !== hosts[0]?.id ? hostId : undefined;
      router.push(buildConsoleUrl(section, { host: hostParam }));
    },
    [hosts, router]
  );

  const handleChangeActiveHost = useCallback(
    (hostId: string) => {
      setSelectedHostId(hostId);
      const hostParam = hosts.length > 1 && hostId !== hosts[0]?.id ? hostId : undefined;
      const nextUrl = buildConsoleUrl(activeSection, {
        host: hostParam,
        tab: activeTabParam,
        member:
          activeSection === 'workspaces' || activeSection === 'media-player'
            ? selectedWorkspaceMemberId || undefined
            : undefined,
        domain: activeSection === 'forms' ? selectedFormsDomain || undefined : undefined,
      });
      router.replace(nextUrl, { scroll: false });
    },
    [
      hosts,
      activeSection,
      activeTabParam,
      selectedWorkspaceMemberId,
      selectedFormsDomain,
      router,
    ]
  );

  const handleTabChange = useCallback(
    (nextTab: string) => {
      const nextUrl = buildConsoleUrl(activeSection, {
        host: stickyHostParam,
        tab: nextTab,
        member:
          activeSection === 'workspaces' || activeSection === 'media-player'
            ? selectedWorkspaceMemberId || undefined
            : undefined,
        domain: activeSection === 'forms' ? selectedFormsDomain || undefined : undefined,
      });
      if (nextUrl !== currentUrl) {
        router.replace(nextUrl, { scroll: false });
      }
    },
    [
      activeSection,
      stickyHostParam,
      selectedWorkspaceMemberId,
      selectedFormsDomain,
      currentUrl,
      router,
    ]
  );

  const handleCopyShortcut = useCallback(async () => {
    try {
      const fullUrl =
        typeof window !== 'undefined' ? `${window.location.origin}${currentUrl}` : currentUrl;
      await navigator.clipboard.writeText(fullUrl);
      setCopiedShortcut(true);
      setTimeout(() => setCopiedShortcut(false), 1800);
    } catch {
      // Ignore clipboard failures in restricted frames
    }
  }, [currentUrl]);

  if (!authStatus) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center">
        <div className="text-sm text-slate-500">Initializing PapiHost control plane...</div>
      </div>
    );
  }

  if (!sessionToken) {
    return (
      <AuthGate
        authStatus={authStatus}
        destinationPath={currentUrl}
        destinationLabel={CONSOLE_SECTION_META[activeSection].title}
        onAuthenticated={(token) => {
          setSessionToken(token);
          setAuthStatus((prev) =>
            prev ? { ...prev, authenticated: true, mode: prev.envPasscodeActive ? 'env' : 'claimed' } : prev
          );
        }}
      />
    );
  }

  return (
    <div className="min-h-screen bg-slate-50 flex">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex lg:flex-col w-64 shrink-0 border-r border-slate-200 bg-white">
        <div className="h-14 px-6 border-b border-slate-200 flex items-center">
          <Link
            href={buildConsoleUrl('overview', { host: stickyHostParam })}
            onClick={() => setMobileMenuOpen(false)}
            className="font-display text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0"
          >
            PapiHost
          </Link>
        </div>

        <nav className="flex-1 p-3 space-y-1">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activeSection === item.id;
            return (
              <Link
                key={item.id}
                href={buildConsoleUrl(item.id, { host: stickyHostParam })}
                onClick={() => setMobileMenuOpen(false)}
                aria-current={active ? 'page' : undefined}
                className={`w-full h-10 px-3 rounded-lg text-sm font-medium flex items-center gap-2.5 transition-colors whitespace-nowrap ${
                  active
                    ? 'bg-blue-50 text-blue-700'
                    : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                }`}
              >
                <Icon className={`w-4 h-4 shrink-0 ${active ? 'text-blue-600' : 'text-slate-400'}`} />
                <span className="truncate">{item.label}</span>
              </Link>
            );
          })}
        </nav>

        <div className="p-4 border-t border-slate-200 space-y-2 text-xs text-slate-500">
          <div className="flex items-center justify-between">
            <span>MCP Endpoint</span>
            <span className="font-mono text-slate-700">/api/mcp</span>
          </div>
          <div className="flex items-center justify-between">
            <span>Agent Source</span>
            <span className="font-mono text-slate-700">/php-src</span>
          </div>
        </div>
      </aside>

      {/* Mobile Drawer */}
      <AnimatePresence>
        {mobileMenuOpen && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.15 }}
            className="fixed inset-0 z-50 lg:hidden flex"
          >
            <div
              className="fixed inset-0 bg-slate-900/40"
              onClick={() => setMobileMenuOpen(false)}
            />
            <div className="relative w-64 max-w-[80vw] bg-white h-full flex flex-col border-r border-slate-200">
              <div className="h-14 px-5 border-b border-slate-200 flex items-center justify-between">
                <span className="font-display text-lg font-bold tracking-tight text-slate-900">
                  PapiHost
                </span>
                <button
                  type="button"
                  onClick={() => setMobileMenuOpen(false)}
                  className="p-1.5 text-slate-500 hover:text-slate-900"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
              <nav className="flex-1 p-3 space-y-1 overflow-y-auto">
                {NAV_ITEMS.map((item) => {
                  const Icon = item.icon;
                  const active = activeSection === item.id;
                  return (
                    <Link
                      key={item.id}
                      href={buildConsoleUrl(item.id, { host: stickyHostParam })}
                      onClick={() => setMobileMenuOpen(false)}
                      aria-current={active ? 'page' : undefined}
                      className={`w-full h-11 px-3 rounded-lg text-sm font-medium flex items-center gap-2.5 ${
                        active ? 'bg-blue-50 text-blue-700' : 'text-slate-600 hover:bg-slate-100'
                      }`}
                    >
                      <Icon className="w-4 h-4 shrink-0" />
                      <span>{item.label}</span>
                    </Link>
                  );
                })}
              </nav>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Main Content Shell */}
      <div className="flex-1 min-w-0 flex flex-col">
        <header className="h-14 border-b border-slate-200 bg-white px-4 sm:px-6 flex items-center justify-between gap-4 sticky top-0 z-20">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="lg:hidden p-2 -ml-2 text-slate-600 hover:text-slate-900"
              aria-label="Open navigation"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="flex items-center gap-2 text-sm min-w-0">
              <span className="text-slate-400 hidden sm:inline">PapiHost</span>
              <span className="text-slate-300 hidden sm:inline" aria-hidden="true">
                /
              </span>
              <span className="font-medium text-slate-900 truncate">
                {SECTION_TITLES[activeSection]}
              </span>
            </div>
            <button
              type="button"
              onClick={() => void handleCopyShortcut()}
              title={`Copy direct link (${currentUrl})`}
              className="hidden md:inline-flex items-center gap-1.5 h-7 px-2 rounded-md border border-slate-200 bg-slate-50 hover:bg-slate-100 text-[11px] font-mono text-slate-600 hover:text-slate-900 transition-colors max-w-[260px] shrink-0"
            >
              {copiedShortcut ? (
                <Check className="w-3 h-3 text-emerald-600 shrink-0" />
              ) : (
                <Link2 className="w-3 h-3 text-slate-400 shrink-0" />
              )}
              <span className="truncate">{copiedShortcut ? 'Link copied' : currentUrl}</span>
            </button>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            {hosts.length > 0 && (
              <select
                aria-label="Active PHP host"
                value={activeHost?.id || ''}
                onChange={(e) => handleChangeActiveHost(e.target.value)}
                className="h-9 max-w-[180px] sm:max-w-[220px] px-2.5 text-xs bg-slate-50 border border-slate-300 rounded-lg text-slate-800 focus:outline-none focus:border-blue-600"
              >
                {hosts.map((h) => (
                  <option key={h.id} value={h.id}>
                    {h.name}
                  </option>
                ))}
              </select>
            )}

            <button
              type="button"
              onClick={() => setSessionToken(null)}
              className="h-9 px-3 bg-white hover:bg-slate-50 border border-slate-300 text-slate-700 text-xs font-medium rounded-lg transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span>Lock</span>
            </button>
          </div>
        </header>

        <main className="flex-1 w-full max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-7">
          <motion.div
            key={activeSection}
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
          >
            {activeSection === 'overview' && (
              <OverviewPanel
                hosts={hosts}
                activity={activity}
                phpSrcCount={phpSrcFiles.length}
                mcpTokenCount={mcpTokens.length}
                envMcpActive={envMcpActive}
                seoStatus={seoStatus}
                seoUpdating={seoUpdating}
                onUpdateSeoSwitch={handleUpdateSeoSwitch}
                onNavigate={handleNavigate}
                onSelectHostAndNavigate={handleSelectHostAndNavigate}
              />
            )}

            {activeSection === 'hosts' && (
              <HostsPanel
                token={sessionToken}
                hosts={hosts}
                onRefresh={refreshHosts}
                onSelectHostAndNavigate={handleSelectHostAndNavigate}
              />
            )}

            {activeSection === 'domains' && (
              <DomainsPanel
                key={activeHost?.id || 'none'}
                token={sessionToken}
                activeHost={activeHost}
                onNavigate={handleNavigate}
                onOpenForms={(domainHost) => {
                  setSelectedFormsDomain(domainHost);
                  handleNavigate('forms', { domain: domainHost });
                }}
              />
            )}

            {activeSection === 'forms' && (
              <DomainFormsPanel
                key={`${activeHost?.id || 'none'}:${effectiveFormsDomain || 'default'}`}
                token={sessionToken}
                activeHost={activeHost}
                initialDomain={effectiveFormsDomain}
                onNavigate={handleNavigate}
              />
            )}

            {activeSection === 'plugins' && (
              <PluginsPanel
                key={activeHost?.id || 'none'}
                token={sessionToken}
                activeHost={activeHost}
                initialTab={activeTabParam}
                onTabChange={handleTabChange}
                onNavigate={handleNavigate}
              />
            )}

            {activeSection === 'files' && (
              <FilesDeployPanel
                key={activeHost?.id || 'none'}
                token={sessionToken}
                activeHost={activeHost}
                initialTab={activeTabParam}
                onTabChange={handleTabChange}
                onNavigate={handleNavigate}
              />
            )}

            {activeSection === 'database' && (
              <DatabaseLogsPanel
                key={activeHost?.id || 'none'}
                token={sessionToken}
                activeHost={activeHost}
                initialTab={activeTabParam}
                onTabChange={handleTabChange}
                onNavigate={handleNavigate}
              />
            )}

            {activeSection === 'emails' && (
              <EmailsPanel
                key={activeHost?.id || 'none'}
                token={sessionToken}
                activeHost={activeHost}
                onNavigate={handleNavigate}
              />
            )}

            {activeSection === 'members' && (
              <MembersPanel
                key={activeHost?.id || 'none'}
                token={sessionToken}
                activeHost={activeHost}
                onNavigate={handleNavigate}
                onOpenWorkspace={(memberId) => {
                  setSelectedWorkspaceMemberId(memberId);
                  handleNavigate('workspaces', { member: memberId });
                }}
                onIssueScopedToken={(hostId, memberId, memberName) => {
                  setMcpTokenDraft({
                    hostId,
                    memberId,
                    label: `${memberName} (${memberId})`,
                  });
                  handleNavigate('mcp', { host: hostId });
                }}
              />
            )}

            {activeSection === 'workspaces' && (
              <WorkspacesPanel
                key={`${activeHost?.id || 'none'}:${effectiveWorkspaceMemberId || 'default'}`}
                token={sessionToken}
                activeHost={activeHost}
                initialMemberId={effectiveWorkspaceMemberId}
                initialTab={activeTabParam}
                onTabChange={handleTabChange}
                onNavigate={handleNavigate}
              />
            )}

            {activeSection === 'media-player' && (
              <PublishedMediaPlayer
                key={`media:${activeHost?.id || 'none'}:${effectiveWorkspaceMemberId || 'default'}`}
                consoleToken={sessionToken}
                consoleHost={activeHost}
                initialMemberId={effectiveWorkspaceMemberId}
                embedded
              />
            )}

            {activeSection === 'php-src' && (
              <PhpSrcPanel
                token={sessionToken}
                files={phpSrcFiles}
                totalBytes={phpSrcTotalBytes}
              />
            )}

            {activeSection === 'agent-hub' && (
              <AgentHubPanel
                token={sessionToken}
                activeHost={activeHost}
                initialTab={activeTabParam}
                onTabChange={handleTabChange}
              />
            )}

            {activeSection === 'mcp' && (
              <McpAgentsPanel
                key={
                  mcpInspectorDraft
                    ? `insp:${mcpInspectorDraft.method}:${mcpInspectorDraft.label || ''}`
                    : mcpTokenDraft
                      ? `${mcpTokenDraft.hostId}:${mcpTokenDraft.memberId}`
                      : 'mcp-default'
                }
                token={sessionToken}
                hosts={hosts}
                activeHost={activeHost}
                mcpTokens={mcpTokens}
                envMcpActive={envMcpActive}
                directEnvMcpConfigured={directEnvMcpConfigured}
                directEnvMcpSource={directEnvMcpSource}
                initialTokenDraft={mcpTokenDraft}
                initialInspectorDraft={mcpInspectorDraft}
                onClearTokenDraft={() => setMcpTokenDraft(null)}
                onClearInspectorDraft={() => setMcpInspectorDraft(null)}
                onOpenDocs={() => handleNavigate('mcp-docs')}
                onRefreshTokens={refreshMcpTokens}
                onRefreshActivity={refreshHosts}
              />
            )}

            {activeSection === 'mcp-docs' && (
              <McpDocsPanel
                activeHost={activeHost}
                onNavigate={handleNavigate}
                onOpenInInspector={(draft) => {
                  setMcpInspectorDraft(draft);
                  handleNavigate('mcp');
                }}
              />
            )}

            {activeSection === 'scaling-docs' && (
              <ScalingDocsView embedded onNavigate={handleNavigate} />
            )}
          </motion.div>
        </main>
      </div>
    </div>
  );
}
