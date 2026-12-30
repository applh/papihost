import type { NavSection } from '@/components/papihost/types';

export interface ConsoleSectionMeta {
  id: NavSection;
  label: string;
  title: string;
  tabs?: readonly string[];
  defaultTab?: string;
}

export const DEFAULT_CONSOLE_SECTION: NavSection = 'overview';

export const CONSOLE_SECTION_LIST: readonly ConsoleSectionMeta[] = [
  { id: 'overview', label: 'Overview', title: 'Overview' },
  { id: 'hosts', label: 'PHP Hosts', title: 'PHP Hosts' },
  { id: 'domains', label: 'Domains', title: 'Domains' },
  { id: 'forms', label: 'Domain Forms', title: 'Domain Forms & Builder' },
  {
    id: 'plugins',
    label: 'Plugins',
    title: 'PHP Plugins (ZIP Ecosystem)',
    tabs: ['installed', 'install', 'registry', 'ecosystems', 'examples', 'validator'],
    defaultTab: 'installed',
  },
  {
    id: 'files',
    label: 'Files & Deploy',
    title: 'Files & Deploy',
    tabs: ['explorer', 'deploy', 'zip-upgrade', 'backups'],
    defaultTab: 'explorer',
  },
  {
    id: 'database',
    label: 'Database & Logs',
    title: 'Database & Logs',
    tabs: ['mariadb', 'access', 'guide', 'explorer', 'logs', 'heartbeat', 'notfound'],
    defaultTab: 'mariadb',
  },
  { id: 'emails', label: 'Emails', title: 'Emails' },
  { id: 'members', label: 'Members', title: 'Members' },
  {
    id: 'workspaces',
    label: 'Workspaces',
    title: 'Virtual Workspaces',
    tabs: ['sqlite', 'mariadb', 'vfs', 'kv', 'schedules'],
    defaultTab: 'sqlite',
  },
  { id: 'media-player', label: 'Media Player', title: 'Multimedia Player' },
  { id: 'php-src', label: 'PHP Agent (php-src)', title: 'PHP Agent (php-src)' },
  {
    id: 'agent-hub',
    label: 'Agent Hub',
    title: 'Agent Hub (Standards & Roadmap)',
    tabs: ['standards', 'features', 'autofeed', 'storage'],
    defaultTab: 'standards',
  },
  { id: 'mcp', label: 'MCP & AI Agents', title: 'MCP & AI Agents' },
  { id: 'mcp-docs', label: 'MCP Docs', title: 'PHP MCP Documentation' },
  { id: 'scaling-docs', label: 'Scale & Plugins', title: 'Scaling Use Cases & Missing Plugins' },
] as const;

export const CONSOLE_SECTION_META: Record<NavSection, ConsoleSectionMeta> = Object.fromEntries(
  CONSOLE_SECTION_LIST.map((item) => [item.id, item])
) as Record<NavSection, ConsoleSectionMeta>;

export interface ConsoleAliasTarget {
  section: NavSection;
  tab?: string;
}

/**
 * Friendly short URL aliases that redirect cleanly to canonical console URLs.
 * Useful as memorable bookmarks and concise shortcuts in chat.
 */
export const CONSOLE_ROUTE_ALIASES: Record<string, ConsoleAliasTarget> = {
  home: { section: 'overview' },
  dashboard: { section: 'overview' },
  features: { section: 'agent-hub', tab: 'features' },
  roadmap: { section: 'agent-hub', tab: 'features' },
  standards: { section: 'agent-hub', tab: 'standards' },
  autofeed: { section: 'agent-hub', tab: 'autofeed' },
  hub: { section: 'agent-hub' },
  agents: { section: 'mcp' },
  tokens: { section: 'mcp' },
  docs: { section: 'mcp-docs' },
  media: { section: 'media-player' },
  player: { section: 'media-player' },
  logs: { section: 'database', tab: 'logs' },
  heartbeat: { section: 'database', tab: 'heartbeat' },
  cron: { section: 'database', tab: 'heartbeat' },
  '404': { section: 'database', tab: 'notfound' },
  notfound: { section: 'database', tab: 'notfound' },
  mariadb: { section: 'database', tab: 'mariadb' },
  sql: { section: 'database', tab: 'explorer' },
  deploy: { section: 'files', tab: 'deploy' },
  backups: { section: 'files', tab: 'backups' },
  scaling: { section: 'scaling-docs' },
  agent: { section: 'php-src' },
};

export function isNavSection(value: string | null | undefined): value is NavSection {
  if (!value) return false;
  return Object.prototype.hasOwnProperty.call(CONSOLE_SECTION_META, value);
}

export function parseConsoleSection(value: string | null | undefined): NavSection {
  const normalized = (value || '').trim().toLowerCase();
  if (isNavSection(normalized)) return normalized;
  return DEFAULT_CONSOLE_SECTION;
}

export function resolveConsoleAlias(value: string | null | undefined): ConsoleAliasTarget | null {
  const normalized = (value || '').trim().toLowerCase();
  if (!normalized) return null;
  return CONSOLE_ROUTE_ALIASES[normalized] || null;
}

export function isValidSectionTab(section: NavSection, tab: string | null | undefined): tab is string {
  if (!tab) return false;
  const allowed = CONSOLE_SECTION_META[section].tabs;
  return Boolean(allowed && allowed.includes(tab));
}

export interface ConsoleUrlOptions {
  host?: string | null;
  tab?: string | null;
  member?: string | null;
  domain?: string | null;
}

export function buildConsoleUrl(section: NavSection, options?: ConsoleUrlOptions): string {
  const basePath = `/console/${section}`;
  if (!options) return basePath;

  const params = new URLSearchParams();
  const host = options.host?.trim();
  const tab = options.tab?.trim();
  const member = options.member?.trim();
  const domain = options.domain?.trim();

  if (host) {
    params.set('host', host);
  }
  if (tab && isValidSectionTab(section, tab) && tab !== CONSOLE_SECTION_META[section].defaultTab) {
    params.set('tab', tab);
  }
  if (member && (section === 'workspaces' || section === 'media-player')) {
    params.set('member', member);
  }
  if (domain && section === 'forms') {
    params.set('domain', domain);
  }

  const query = params.toString();
  return query ? `${basePath}?${query}` : basePath;
}
