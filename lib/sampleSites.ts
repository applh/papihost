import JSZip from 'jszip';
import {
  validateFormSpec,
  type DomainFormSpec,
  type FormAction,
} from './formSchema.ts';

export type SampleSiteId =
  | 'saas-waitlist'
  | 'agency-portfolio'
  | 'event-rsvp'
  | 'support-hub'
  | 'editorial-docs-hub'
  | 'programmatic-directory-kit';

export interface SampleSiteCustomization {
  siteName?: string;
  tagline?: string;
  accentColor?: string;
  enableEmail?: boolean;
  emailAlias?: string;
}

export interface NormalizedSampleCustomization {
  siteName: string;
  tagline: string;
  accentColor: string;
  enableEmail: boolean;
  emailAlias: string;
}

export interface SampleSiteDefinition {
  id: SampleSiteId;
  name: string;
  category: string;
  summary: string;
  defaultSiteName: string;
  defaultTagline: string;
  defaultAccentColor: string;
  themeMode: 'dark' | 'light';
  pages: string[];
  formIds: string[];
  highlights: string[];
  recommendedSpaFallback: boolean;
}

export interface BuiltSampleSite {
  sample: SampleSiteDefinition;
  customization: NormalizedSampleCustomization;
  files: Record<string, string>;
  forms: DomainFormSpec[];
  zipFileName: string;
}

const HEX_COLOR_REGEX = /^#[0-9a-fA-F]{6}$/;
const ALIAS_SLUG_REGEX = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const CONTROL_CHAR_REGEX = /[\x00-\x1f\x7f]/g;

export const SAMPLE_SITES: SampleSiteDefinition[] = [
  {
    id: 'saas-waitlist',
    name: 'SaaS Product Launch & Waitlist',
    category: 'Landing Page',
    summary:
      'Dark-mode product launch page with conditional team/company waitlist form and AJAX JSON confirmation.',
    defaultSiteName: 'Vektor Cloud',
    defaultTagline:
      'Edge telemetry and zero-config observability built for fast engineering teams.',
    defaultAccentColor: '#2563eb',
    themeMode: 'dark',
    pages: ['index.html'],
    formIds: ['waitlist'],
    highlights: ['Conditional visible_when', 'Dark theme form', 'AJAX JSON submit'],
    recommendedSpaFallback: false,
  },
  {
    id: 'agency-portfolio',
    name: 'Multi-Page Studio & Agency',
    category: 'Multi-Page Site',
    summary:
      'Three-page editorial studio site (/ , /services/ , /contact/) with a two-column inquiry form and clean URLs.',
    defaultSiteName: 'Atelier Nord',
    defaultTagline:
      'Independent digital product design and resilient web engineering studio.',
    defaultAccentColor: '#0f766e',
    themeMode: 'light',
    pages: ['index.html', 'services/index.html', 'contact/index.html'],
    formIds: ['contact'],
    highlights: ['3 clean-URL pages', 'Two-column layout', 'Conditional budget field'],
    recommendedSpaFallback: false,
  },
  {
    id: 'event-rsvp',
    name: 'Event & Workshop RSVP',
    category: 'Redirect Flow',
    summary:
      'Conference landing page with attendance-mode conditional fields and a dedicated /thanks/ PRG redirect page.',
    defaultSiteName: 'WebCraft Summit',
    defaultTagline:
      'A one-day hands-on workshop on zero-overhead caching, static ZIP publishing, and PHP security.',
    defaultAccentColor: '#d97706',
    themeMode: 'light',
    pages: ['index.html', 'thanks/index.html'],
    formIds: ['rsvp'],
    highlights: ['PRG /thanks/ redirect', 'Radio & number fields', 'Attendance logic'],
    recommendedSpaFallback: false,
  },
  {
    id: 'support-hub',
    name: 'Customer Support & Feedback Hub',
    category: 'Multi-Form Portal',
    summary:
      'Help center bundling two separate forms (bug-report + feature-request) inside one 1-inode site archive.',
    defaultSiteName: 'Beacon Desk',
    defaultTagline:
      'Report technical issues or propose improvements directly to our product engineering team.',
    defaultAccentColor: '#4f46e5',
    themeMode: 'light',
    pages: ['index.html', 'bugs/index.html', 'ideas/index.html'],
    formIds: ['bug-report', 'feature-request'],
    highlights: ['2 forms in 1 ZIP', 'Multi-form discovery', 'Per-form SQLite collections'],
    recommendedSpaFallback: false,
  },
  {
    id: 'editorial-docs-hub',
    name: 'Editorial Blog & Docs Hub (100p Pattern)',
    category: '100-Page Architecture',
    summary:
      'Multi-section documentation and editorial hub with nested clean URLs, custom 404.html, Cmd+K search hooks, comments container, and docs feedback form.',
    defaultSiteName: 'Atlas Docs',
    defaultTagline:
      'Structured product documentation, release notes, and developer guides engineered for 100+ page scale.',
    defaultAccentColor: '#2563eb',
    themeMode: 'light',
    pages: [
      'index.html',
      'docs/index.html',
      'docs/getting-started/index.html',
      'docs/api/index.html',
      'blog/index.html',
      '404.html',
    ],
    formIds: ['docs-feedback'],
    highlights: ['Nested clean URLs + 404.html', 'Search & comments hooks', 'Sitemap & CMS ready'],
    recommendedSpaFallback: false,
  },
  {
    id: 'programmatic-directory-kit',
    name: 'Programmatic Directory Kit (1,000p+ Pattern)',
    category: '1,000+ Page Scale',
    summary:
      'High-scale directory & catalog starter pairing static landing shells with content-collections-cms, site-search-index, cache-warmer-edge, and listing submission form.',
    defaultSiteName: 'CloudStack Index',
    defaultTagline:
      'Curated infrastructure directory built for 1,000+ dynamic SQLite collection routes, instant search, and granular prefix cache invalidation.',
    defaultAccentColor: '#0f766e',
    themeMode: 'light',
    pages: [
      'index.html',
      'directory/index.html',
      'directory/eu-cloud/index.html',
      'directory/edge-cdn/index.html',
      'submit/index.html',
      '404.html',
    ],
    formIds: ['directory-listing'],
    highlights: ['1,000p+ CMS + Search ready', 'Custom 404.html + comments', 'Listing submission form'],
    recommendedSpaFallback: false,
  },
];

export const SAMPLE_ACCENT_SWATCHES = [
  { label: 'Cobalt', value: '#2563eb' },
  { label: 'Teal', value: '#0f766e' },
  { label: 'Amber', value: '#d97706' },
  { label: 'Indigo', value: '#4f46e5' },
  { label: 'Rose', value: '#e11d48' },
  { label: 'Slate', value: '#0f172a' },
] as const;

export function getSampleSiteById(id: string): SampleSiteDefinition | null {
  const normalized = id.trim().toLowerCase();
  return SAMPLE_SITES.find((s) => s.id === normalized) ?? null;
}

export function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function cleanText(raw: string | undefined, fallback: string, maxLen: number): string {
  if (typeof raw !== 'string') return fallback;
  const stripped = raw.replace(CONTROL_CHAR_REGEX, ' ').replace(/\s+/g, ' ').trim();
  if (!stripped) return fallback;
  return stripped.slice(0, maxLen);
}

export function sanitizeSampleCustomization(
  sample: SampleSiteDefinition,
  input?: SampleSiteCustomization
): NormalizedSampleCustomization {
  const siteName = cleanText(input?.siteName, sample.defaultSiteName, 80);
  const tagline = cleanText(input?.tagline, sample.defaultTagline, 180);

  const rawColor = typeof input?.accentColor === 'string' ? input.accentColor.trim() : '';
  const accentColor = HEX_COLOR_REGEX.test(rawColor)
    ? rawColor.toLowerCase()
    : sample.defaultAccentColor;

  const rawAlias = typeof input?.emailAlias === 'string' ? input.emailAlias.trim().toLowerCase() : '';
  const emailAlias = ALIAS_SLUG_REGEX.test(rawAlias) ? rawAlias : 'default';
  const enableEmail = Boolean(input?.enableEmail) && ALIAS_SLUG_REGEX.test(emailAlias);

  return {
    siteName,
    tagline,
    accentColor,
    enableEmail,
    emailAlias,
  };
}

function buildActions(
  collection: string,
  subjectTemplate: string,
  replyToField: string,
  cfg: NormalizedSampleCustomization
): FormAction[] {
  const actions: FormAction[] = [
    {
      type: 'save_db',
      collection,
    },
  ];
  if (cfg.enableEmail) {
    actions.push({
      type: 'send_email',
      to_alias: cfg.emailAlias,
      subject_template: subjectTemplate,
      reply_to_field: replyToField,
    });
  }
  return actions;
}

function buildSaasWaitlistSite(
  sample: SampleSiteDefinition,
  cfg: NormalizedSampleCustomization
): { files: Record<string, string>; forms: DomainFormSpec[] } {
  const safeName = escapeHtml(cfg.siteName);
  const safeTagline = escapeHtml(cfg.tagline);

  const waitlistForm: DomainFormSpec = {
    schema_version: '1.0',
    id: 'waitlist',
    public: {
      title: `Join the ${cfg.siteName} Early Access`,
      description: 'Reserve a workspace invite and get notified as soon as your onboarding slot opens.',
      submit_label: 'Request Early Access',
      ui: {
        layout: 'stacked',
        theme: 'dark',
        accent_color: cfg.accentColor,
      },
      fields: [
        {
          name: 'full_name',
          type: 'text',
          label: 'Full Name',
          placeholder: 'Ada Lovelace',
          required: true,
          min_length: 2,
          max_length: 120,
        },
        {
          name: 'email',
          type: 'email',
          label: 'Work Email',
          placeholder: 'ada@acme.dev',
          required: true,
          max_length: 254,
        },
        {
          name: 'team_size',
          type: 'select',
          label: 'Team Size',
          required: true,
          options: [
            { value: 'solo', label: 'Solo Builder (1)' },
            { value: 'startup', label: 'Startup (2–15)' },
            { value: 'growth', label: 'Growth (16–100)' },
            { value: 'enterprise', label: 'Enterprise (100+)' },
          ],
        },
        {
          name: 'company',
          type: 'text',
          label: 'Company / Organization',
          placeholder: 'Acme Systems',
          required: true,
          max_length: 120,
          visible_when: { field: 'team_size', op: 'neq', value: 'solo' },
        },
        {
          name: 'use_case',
          type: 'textarea',
          label: 'What are you looking to monitor or deploy?',
          placeholder: 'Share your stack or goals (optional)...',
          required: false,
          max_length: 1000,
          rows: 3,
        },
        {
          name: 'consent',
          type: 'checkbox',
          label: `Yes, email me when my ${cfg.siteName} early-access invite is ready.`,
          required: true,
        },
      ],
    },
    private: {
      rate_limit: { max_requests: 5, window_sec: 300 },
      anti_spam: { honeypot: true, require_token: true, min_submit_sec: 2 },
      actions: buildActions(
        'waitlist_signups',
        `[{{host}}] Waitlist signup from {{full_name}} ({{team_size}})`,
        'email',
        cfg
      ),
      response: {
        mode: 'json',
        success_message: `You are on the ${cfg.siteName} early-access list. We will reach out shortly.`,
        success_redirect: '',
      },
    },
  };

  const css = `:root {
  --bg: #070b14;
  --surface: #0f172a;
  --surface-2: #111c33;
  --border: rgba(148, 163, 184, 0.2);
  --text: #f8fafc;
  --muted: #94a3b8;
  --accent: ${cfg.accentColor};
}
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; background: var(--bg); color: var(--text); font-family: ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; line-height: 1.6; }
a { color: inherit; text-decoration: none; }
.wrap { max-width: 1080px; margin: 0 auto; padding: 0 24px; }
header { border-bottom: 1px solid var(--border); position: sticky; top: 0; background: rgba(7, 11, 20, 0.9); backdrop-filter: blur(10px); z-index: 20; }
.nav { height: 64px; display: flex; align-items: center; justify-content: space-between; gap: 16px; }
.brand { font-weight: 700; letter-spacing: -0.02em; display: inline-flex; align-items: center; gap: 10px; }
.brand-mark { width: 10px; height: 10px; border-radius: 3px; background: var(--accent); display: inline-block; }
.nav-links { display: flex; align-items: center; gap: 20px; font-size: 14px; color: var(--muted); }
.nav-links a:hover { color: var(--text); }
.btn { display: inline-flex; align-items: center; justify-content: center; height: 40px; padding: 0 18px; border-radius: 8px; background: var(--accent); color: #fff; font-weight: 600; font-size: 14px; border: 0; }
.hero { padding: 72px 0 56px; display: grid; grid-template-columns: 1.1fr 0.9fr; gap: 48px; align-items: start; }
@media (max-width: 860px) { .hero { grid-template-columns: 1fr; padding: 44px 0; } }
.eyebrow { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; text-transform: uppercase; letter-spacing: 0.12em; color: #93c5fd; margin-bottom: 14px; }
h1 { font-size: clamp(2.1rem, 4.2vw, 3.25rem); line-height: 1.08; letter-spacing: -0.03em; margin: 0 0 18px; }
.lead { font-size: 17px; color: var(--muted); margin: 0 0 28px; max-width: 52ch; }
.metrics { display: grid; grid-template-columns: repeat(3, 1fr); gap: 14px; padding-top: 24px; border-top: 1px solid var(--border); }
.metric-val { font-size: 22px; font-weight: 700; font-variant-numeric: tabular-nums; }
.metric-lbl { font-size: 12px; color: var(--muted); }
.card { background: var(--surface); border: 1px solid var(--border); border-radius: 14px; padding: 28px; }
.features { padding: 56px 0; border-top: 1px solid var(--border); }
.grid-3 { display: grid; grid-template-columns: repeat(3, 1fr); gap: 20px; margin-top: 24px; }
@media (max-width: 760px) { .grid-3 { grid-template-columns: 1fr; } }
.feature-card { background: var(--surface-2); border: 1px solid var(--border); border-radius: 12px; padding: 22px; }
.feature-card h3 { margin: 0 0 8px; font-size: 16px; }
.feature-card p { margin: 0; font-size: 14px; color: var(--muted); }
footer { border-top: 1px solid var(--border); padding: 28px 0; font-size: 13px; color: var(--muted); }
`;

  const indexHtml = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${safeName} — Early Access</title>
  <meta name="description" content="${safeTagline}" />
  <link rel="stylesheet" href="/assets/styles.css" />
</head>
<body>
  <header>
    <div class="wrap nav">
      <a class="brand" href="/"><span class="brand-mark" aria-hidden="true"></span>${safeName}</a>
      <nav class="nav-links" aria-label="Primary">
        <a href="#capabilities">Capabilities</a>
        <a class="btn" href="#early-access">Get Early Access</a>
      </nav>
    </div>
  </header>

  <main class="wrap">
    <section class="hero">
      <div>
        <div class="eyebrow">Private Beta · Now Enrolling</div>
        <h1>Ship faster with clarity from day one.</h1>
        <p class="lead">${safeTagline}</p>
        <div class="metrics">
          <div>
            <div class="metric-val">0 ms</div>
            <div class="metric-lbl">Static edge cache</div>
          </div>
          <div>
            <div class="metric-val">99.98%</div>
            <div class="metric-lbl">Target availability</div>
          </div>
          <div>
            <div class="metric-val">&lt; 5 min</div>
            <div class="metric-lbl">Setup from deploy</div>
          </div>
        </div>
      </div>

      <div id="early-access" class="card">
        <papihost-form id="waitlist"></papihost-form>
      </div>
    </section>

    <section id="capabilities" class="features">
      <div class="eyebrow">Platform Highlights</div>
      <div class="grid-3">
        <article class="feature-card">
          <h3>Zero-Overhead Delivery</h3>
          <p>Static pages stay warm in Tier-1 Apache cache while interactive forms fetch stateless security tokens on demand.</p>
        </article>
        <article class="feature-card">
          <h3>Conditional Lead Qualification</h3>
          <p>Team size automatically reveals organization fields without shipping heavy client frameworks.</p>
        </article>
        <article class="feature-card">
          <h3>Isolated Per-Domain Storage</h3>
          <p>Every early-access submission persists cleanly in per-domain SQLite with optional email notifications.</p>
        </article>
      </div>
    </section>
  </main>

  <footer>
    <div class="wrap">© ${safeName}. Published as a 1-inode static ZIP archive with native domain forms.</div>
  </footer>

  <script defer src="/_forms/runtime.js"></script>
</body>
</html>
`;

  return {
    files: {
      'index.html': indexHtml,
      'assets/styles.css': css,
      '.papihost/forms/waitlist.json': JSON.stringify(waitlistForm, null, 2) + '\n',
    },
    forms: [waitlistForm],
  };
}

function buildAgencyPortfolioSite(
  sample: SampleSiteDefinition,
  cfg: NormalizedSampleCustomization
): { files: Record<string, string>; forms: DomainFormSpec[] } {
  const safeName = escapeHtml(cfg.siteName);
  const safeTagline = escapeHtml(cfg.tagline);

  const contactForm: DomainFormSpec = {
    schema_version: '1.0',
    id: 'contact',
    public: {
      title: `Start a Project with ${cfg.siteName}`,
      description: 'Share a few details about your goals and we will respond within one business day.',
      submit_label: 'Send Project Inquiry',
      ui: {
        layout: 'two_column',
        theme: 'inherit',
        accent_color: cfg.accentColor,
      },
      fields: [
        {
          name: 'full_name',
          type: 'text',
          label: 'Your Name',
          placeholder: 'Claire Martin',
          required: true,
          min_length: 2,
          max_length: 120,
          width: 'half',
        },
        {
          name: 'email',
          type: 'email',
          label: 'Email Address',
          placeholder: 'claire@company.com',
          required: true,
          max_length: 254,
          width: 'half',
        },
        {
          name: 'project_type',
          type: 'select',
          label: 'Engagement Type',
          required: true,
          width: 'half',
          options: [
            { value: 'brand', label: 'Brand & Marketing Site' },
            { value: 'web_app', label: 'Web Application UI' },
            { value: 'redesign', label: 'Architecture & Redesign' },
            { value: 'advisory', label: 'Technical Advisory' },
          ],
        },
        {
          name: 'budget',
          type: 'select',
          label: 'Estimated Budget',
          required: true,
          width: 'half',
          visible_when: { field: 'project_type', op: 'not_empty' },
          options: [
            { value: 'under_10k', label: 'Under $10k' },
            { value: '10k_25k', label: '$10k – $25k' },
            { value: '25k_50k', label: '$25k – $50k' },
            { value: '50k_plus', label: '$50k+' },
          ],
        },
        {
          name: 'target_date',
          type: 'date',
          label: 'Target Launch Date',
          required: false,
          width: 'half',
        },
        {
          name: 'website',
          type: 'url',
          label: 'Current Website (optional)',
          placeholder: 'https://example.com',
          required: false,
          width: 'half',
        },
        {
          name: 'brief',
          type: 'textarea',
          label: 'Project Brief',
          placeholder: 'Tell us what you are building, timeline constraints, and success criteria...',
          required: true,
          min_length: 15,
          max_length: 2500,
          rows: 4,
          width: 'full',
        },
        {
          name: 'consent',
          type: 'checkbox',
          label: `I agree that ${cfg.siteName} may contact me regarding this project inquiry.`,
          required: true,
          width: 'full',
        },
      ],
    },
    private: {
      rate_limit: { max_requests: 5, window_sec: 300 },
      anti_spam: { honeypot: true, require_token: true, min_submit_sec: 2 },
      actions: buildActions(
        'project_inquiries',
        `[{{host}}] New {{project_type}} inquiry from {{full_name}}`,
        'email',
        cfg
      ),
      response: {
        mode: 'json',
        success_message: 'Thank you for reaching out. Your project brief has been received.',
        success_redirect: '',
      },
    },
  };

  const css = `:root {
  --bg: #fafaf9;
  --surface: #ffffff;
  --ink: #18181b;
  --muted: #52525b;
  --border: #e4e4e7;
  --accent: ${cfg.accentColor};
}
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; background: var(--bg); color: var(--ink); font-family: ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; line-height: 1.6; }
a { color: inherit; text-decoration: none; }
.wrap { max-width: 1040px; margin: 0 auto; padding: 0 24px; }
header { border-bottom: 1px solid var(--border); background: var(--surface); }
.nav { height: 68px; display: flex; align-items: center; justify-content: space-between; gap: 20px; }
.brand { font-size: 18px; font-weight: 700; letter-spacing: -0.02em; }
.links { display: flex; align-items: center; gap: 22px; font-size: 14px; color: var(--muted); }
.links a.active, .links a:hover { color: var(--ink); font-weight: 600; }
.btn { display: inline-flex; align-items: center; justify-content: center; height: 42px; padding: 0 20px; border-radius: 8px; background: var(--accent); color: #fff; font-weight: 600; font-size: 14px; }
.btn-outline { display: inline-flex; align-items: center; justify-content: center; height: 42px; padding: 0 20px; border-radius: 8px; border: 1px solid var(--border); background: var(--surface); color: var(--ink); font-weight: 600; font-size: 14px; }
.section { padding: 64px 0; }
.hero h1 { font-family: Georgia, "Times New Roman", serif; font-size: clamp(2.2rem, 4.5vw, 3.6rem); font-weight: 400; line-height: 1.1; letter-spacing: -0.02em; margin: 0 0 20px; max-width: 18ch; }
.lead { font-size: 18px; color: var(--muted); max-width: 56ch; margin: 0 0 28px; }
.actions { display: flex; flex-wrap: wrap; gap: 12px; }
.grid-3 { display: grid; grid-template-columns: repeat(3, 1fr); gap: 20px; margin-top: 32px; }
@media (max-width: 780px) { .grid-3 { grid-template-columns: 1fr; } }
.card { background: var(--surface); border: 1px solid var(--border); border-radius: 12px; padding: 26px; }
.card h2, .card h3 { margin: 0 0 10px; font-size: 18px; }
.card p { margin: 0; font-size: 14px; color: var(--muted); }
.kicker { font-size: 12px; text-transform: uppercase; letter-spacing: 0.1em; color: var(--accent); font-weight: 600; margin-bottom: 10px; }
footer { border-top: 1px solid var(--border); padding: 28px 0; font-size: 13px; color: var(--muted); margin-top: 40px; }
`;

  const renderHeader = (active: 'home' | 'services' | 'contact') => `<header>
    <div class="wrap nav">
      <a class="brand" href="/">${safeName}</a>
      <nav class="links" aria-label="Primary">
        <a href="/"${active === 'home' ? ' class="active"' : ''}>Studio</a>
        <a href="/services/"${active === 'services' ? ' class="active"' : ''}>Services</a>
        <a href="/contact/"${active === 'contact' ? ' class="active"' : ''}>Contact</a>
      </nav>
    </div>
  </header>`;

  const indexHtml = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${safeName} — Digital Product Studio</title>
  <meta name="description" content="${safeTagline}" />
  <link rel="stylesheet" href="/assets/styles.css" />
</head>
<body>
  ${renderHeader('home')}
  <main class="wrap">
    <section class="section hero">
      <div class="kicker">Design &amp; Engineering</div>
      <h1>Thoughtful websites built to endure.</h1>
      <p class="lead">${safeTagline}</p>
      <div class="actions">
        <a class="btn" href="/contact/">Start a Project</a>
        <a class="btn-outline" href="/services/">Explore Services</a>
      </div>
    </section>

    <section class="section" style="padding-top: 0;">
      <div class="grid-3">
        <article class="card">
          <h3>01 · Product Strategy</h3>
          <p>Focused discovery workshops, information architecture, and measurable launch roadmaps.</p>
        </article>
        <article class="card">
          <h3>02 · Interface Craft</h3>
          <p>Accessible typography, calm visual hierarchy, and component systems tailored to your brand.</p>
        </article>
        <article class="card">
          <h3>03 · Static-First Engineering</h3>
          <p>Instant-loading pages backed by lean, secure server endpoints where interactivity matters.</p>
        </article>
      </div>
    </section>
  </main>
  <footer>
    <div class="wrap">© ${safeName} · <a href="/services/">Services</a> · <a href="/contact/">Contact</a></div>
  </footer>
</body>
</html>
`;

  const servicesHtml = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Services — ${safeName}</title>
  <meta name="description" content="Explore engagements and deliverables at ${safeName}." />
  <link rel="stylesheet" href="/assets/styles.css" />
</head>
<body>
  ${renderHeader('services')}
  <main class="wrap section">
    <div class="kicker">Capabilities</div>
    <h1 style="font-family: Georgia, serif; font-weight: 400; font-size: 2.4rem; margin: 0 0 12px;">How we partner with teams</h1>
    <p class="lead">Every engagement combines senior design direction with clean, production-ready frontend delivery.</p>
    <div class="grid-3">
      <article class="card">
        <h3>Launch Websites</h3>
        <p>Editorial landing pages, multi-page corporate sites, and lead-capture forms engineered for speed.</p>
      </article>
      <article class="card">
        <h3>Design Systems</h3>
        <p>Tokenized UI libraries, responsive page templates, and clear documentation for internal teams.</p>
      </article>
      <article class="card">
        <h3>Performance Audits</h3>
        <p>Core Web Vitals tuning, caching architecture, and progressive enhancement without framework bloat.</p>
      </article>
    </div>
    <div style="margin-top: 32px;">
      <a class="btn" href="/contact/">Request a Proposal</a>
    </div>
  </main>
  <footer>
    <div class="wrap">© ${safeName} · <a href="/">Studio</a> · <a href="/contact/">Contact</a></div>
  </footer>
</body>
</html>
`;

  const contactHtml = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Contact — ${safeName}</title>
  <meta name="description" content="Get in touch with ${safeName} to discuss your next project." />
  <link rel="stylesheet" href="/assets/styles.css" />
</head>
<body>
  ${renderHeader('contact')}
  <main class="wrap section">
    <div style="max-width: 760px;">
      <div class="kicker">New Inquiries</div>
      <div class="card">
        <papihost-form id="contact"></papihost-form>
      </div>
    </div>
  </main>
  <footer>
    <div class="wrap">© ${safeName} · <a href="/">Studio</a> · <a href="/services/">Services</a></div>
  </footer>
  <script defer src="/_forms/runtime.js"></script>
</body>
</html>
`;

  return {
    files: {
      'index.html': indexHtml,
      'services/index.html': servicesHtml,
      'contact/index.html': contactHtml,
      'assets/styles.css': css,
      '.papihost/forms/contact.json': JSON.stringify(contactForm, null, 2) + '\n',
    },
    forms: [contactForm],
  };
}

function buildEventRsvpSite(
  sample: SampleSiteDefinition,
  cfg: NormalizedSampleCustomization
): { files: Record<string, string>; forms: DomainFormSpec[] } {
  const safeName = escapeHtml(cfg.siteName);
  const safeTagline = escapeHtml(cfg.tagline);

  const rsvpForm: DomainFormSpec = {
    schema_version: '1.0',
    id: 'rsvp',
    public: {
      title: `Register for ${cfg.siteName}`,
      description: 'Reserve your seat. You will be redirected to a confirmation page upon submitting.',
      submit_label: 'Confirm Registration',
      ui: {
        layout: 'stacked',
        theme: 'light',
        accent_color: cfg.accentColor,
      },
      fields: [
        {
          name: 'attendee_name',
          type: 'text',
          label: 'Attendee Full Name',
          placeholder: 'Jordan Patel',
          required: true,
          min_length: 2,
          max_length: 120,
        },
        {
          name: 'email',
          type: 'email',
          label: 'Email Address',
          placeholder: 'jordan@example.org',
          required: true,
          max_length: 254,
        },
        {
          name: 'attendance_mode',
          type: 'radio',
          label: 'Attendance Format',
          required: true,
          options: [
            { value: 'in_person', label: 'In-Person Workshop' },
            { value: 'livestream', label: 'Live Remote Stream' },
          ],
        },
        {
          name: 'seats',
          type: 'number',
          label: 'Number of In-Person Seats',
          default_value: 1,
          min: 1,
          max: 5,
          required: true,
          visible_when: { field: 'attendance_mode', op: 'eq', value: 'in_person' },
        },
        {
          name: 'dietary',
          type: 'select',
          label: 'Dietary Preference',
          required: false,
          visible_when: { field: 'attendance_mode', op: 'eq', value: 'in_person' },
          options: [
            { value: 'none', label: 'No restrictions' },
            { value: 'vegetarian', label: 'Vegetarian' },
            { value: 'vegan', label: 'Vegan' },
            { value: 'gluten_free', label: 'Gluten-free' },
          ],
        },
        {
          name: 'workshop_track',
          type: 'select',
          label: 'Preferred Breakout Track',
          required: true,
          options: [
            { value: 'caching', label: 'Zero-Overhead Caching & Apache' },
            { value: 'forms', label: 'Stateless Forms & Web Components' },
            { value: 'security', label: 'Shared Hosting Hardening' },
          ],
        },
        {
          name: 'code_of_conduct',
          type: 'checkbox',
          label: 'I agree to follow the community workshop Code of Conduct.',
          required: true,
        },
      ],
    },
    private: {
      rate_limit: { max_requests: 8, window_sec: 300 },
      anti_spam: { honeypot: true, require_token: true, min_submit_sec: 2 },
      actions: buildActions(
        'event_rsvps',
        `[{{host}}] RSVP from {{attendee_name}} ({{attendance_mode}})`,
        'email',
        cfg
      ),
      response: {
        mode: 'redirect',
        success_message: 'Registration confirmed!',
        success_redirect: '/thanks/',
      },
    },
  };

  const css = `:root {
  --bg: #fffdf7;
  --surface: #ffffff;
  --ink: #1c1917;
  --muted: #57534e;
  --border: #e7e5e4;
  --accent: ${cfg.accentColor};
}
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; background: var(--bg); color: var(--ink); font-family: ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; line-height: 1.6; }
a { color: inherit; text-decoration: none; }
.wrap { max-width: 1040px; margin: 0 auto; padding: 0 24px; }
header { border-bottom: 1px solid var(--border); background: var(--surface); }
.nav { height: 64px; display: flex; align-items: center; justify-content: space-between; }
.brand { font-weight: 800; letter-spacing: -0.02em; }
.tag { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; color: var(--accent); font-weight: 600; text-transform: uppercase; letter-spacing: 0.08em; }
.layout { display: grid; grid-template-columns: 1fr 1fr; gap: 40px; padding: 56px 0; align-items: start; }
@media (max-width: 840px) { .layout { grid-template-columns: 1fr; padding: 36px 0; } }
h1 { font-size: clamp(2rem, 4vw, 3.1rem); line-height: 1.08; letter-spacing: -0.03em; margin: 10px 0 16px; }
.lead { color: var(--muted); font-size: 17px; margin: 0 0 28px; }
.schedule { border-top: 1px solid var(--border); margin-top: 24px; }
.slot { display: grid; grid-template-columns: 88px 1fr; gap: 16px; padding: 14px 0; border-bottom: 1px solid var(--border); font-size: 14px; }
.time { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; color: var(--accent); font-weight: 600; }
.card { background: var(--surface); border: 1px solid var(--border); border-radius: 14px; padding: 28px; box-shadow: 0 1px 2px rgba(0, 0, 0, 0.04); }
.btn { display: inline-flex; align-items: center; justify-content: center; height: 42px; padding: 0 20px; border-radius: 8px; background: var(--accent); color: #fff; font-weight: 600; font-size: 14px; }
footer { border-top: 1px solid var(--border); padding: 24px 0; font-size: 13px; color: var(--muted); }
`;

  const indexHtml = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${safeName} — Workshop Registration</title>
  <meta name="description" content="${safeTagline}" />
  <link rel="stylesheet" href="/assets/styles.css" />
</head>
<body>
  <header>
    <div class="wrap nav">
      <a class="brand" href="/">${safeName}</a>
      <span class="tag">In-Person &amp; Livestream</span>
    </div>
  </header>

  <main class="wrap layout">
    <div>
      <div class="tag">One-Day Technical Workshop</div>
      <h1>${safeName}</h1>
      <p class="lead">${safeTagline}</p>

      <div class="schedule" aria-label="Workshop Schedule">
        <div class="slot"><span class="time">09:30</span><div><strong>Opening Keynote</strong> — Fast static delivery on shared hosting.</div></div>
        <div class="slot"><span class="time">11:00</span><div><strong>Hands-On Lab</strong> — Building declarative JSON forms with Light-DOM components.</div></div>
        <div class="slot"><span class="time">14:00</span><div><strong>Security Clinic</strong> — Stateless CSRF tokens, rate limiting, and alias isolation.</div></div>
        <div class="slot"><span class="time">16:00</span><div><strong>Q&amp;A &amp; Live Demos</strong> — Publishing multi-domain sites from single ZIP archives.</div></div>
      </div>
    </div>

    <div class="card">
      <papihost-form id="rsvp"></papihost-form>
    </div>
  </main>

  <footer>
    <div class="wrap">© ${safeName}. Registration powered by PapiHost Domain Forms (PRG redirect mode).</div>
  </footer>
  <script defer src="/_forms/runtime.js"></script>
</body>
</html>
`;

  const thanksHtml = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Registration Confirmed — ${safeName}</title>
  <link rel="stylesheet" href="/assets/styles.css" />
</head>
<body>
  <header>
    <div class="wrap nav">
      <a class="brand" href="/">${safeName}</a>
      <span class="tag">Confirmed</span>
    </div>
  </header>

  <main class="wrap" style="padding: 80px 24px; max-width: 640px;">
    <div class="card">
      <div class="tag">RSVP Received</div>
      <h1 style="font-size: 2rem; margin-top: 8px;">Your seat is reserved.</h1>
      <p class="lead" style="margin-bottom: 24px;">Thank you for registering for ${safeName}. We have recorded your attendance details and track preference.</p>
      <a class="btn" href="/">Back to Event Schedule</a>
    </div>
  </main>
</body>
</html>
`;

  return {
    files: {
      'index.html': indexHtml,
      'thanks/index.html': thanksHtml,
      'assets/styles.css': css,
      '.papihost/forms/rsvp.json': JSON.stringify(rsvpForm, null, 2) + '\n',
    },
    forms: [rsvpForm],
  };
}

function buildSupportHubSite(
  sample: SampleSiteDefinition,
  cfg: NormalizedSampleCustomization
): { files: Record<string, string>; forms: DomainFormSpec[] } {
  const safeName = escapeHtml(cfg.siteName);
  const safeTagline = escapeHtml(cfg.tagline);

  const bugReportForm: DomainFormSpec = {
    schema_version: '1.0',
    id: 'bug-report',
    public: {
      title: 'Report a Technical Issue',
      description: 'Provide reproduction details so engineering can diagnose and fix the problem quickly.',
      submit_label: 'Submit Bug Report',
      ui: {
        layout: 'stacked',
        theme: 'light',
        accent_color: cfg.accentColor,
      },
      fields: [
        {
          name: 'reporter_name',
          type: 'text',
          label: 'Your Name',
          placeholder: 'Samira Okafor',
          required: true,
          min_length: 2,
          max_length: 120,
        },
        {
          name: 'email',
          type: 'email',
          label: 'Contact Email',
          placeholder: 'samira@example.com',
          required: true,
          max_length: 254,
        },
        {
          name: 'severity',
          type: 'select',
          label: 'Severity',
          required: true,
          options: [
            { value: 'low', label: 'Low — Minor visual or wording issue' },
            { value: 'medium', label: 'Medium — Feature degraded with workaround' },
            { value: 'high', label: 'High — Core workflow blocked' },
            { value: 'critical', label: 'Critical — Outage or data error' },
          ],
        },
        {
          name: 'affected_url',
          type: 'url',
          label: 'Affected Page URL (optional)',
          placeholder: 'https://app.example.com/settings',
          required: false,
        },
        {
          name: 'steps',
          type: 'textarea',
          label: 'Steps to Reproduce',
          placeholder: '1. Go to...\n2. Click...\n3. Observe...',
          required: true,
          min_length: 15,
          max_length: 3000,
          rows: 5,
        },
      ],
    },
    private: {
      rate_limit: { max_requests: 6, window_sec: 300 },
      anti_spam: { honeypot: true, require_token: true, min_submit_sec: 2 },
      actions: buildActions(
        'bug_reports',
        `[{{host}}] [{{severity}}] Bug report from {{reporter_name}}`,
        'email',
        cfg
      ),
      response: {
        mode: 'json',
        success_message: 'Bug report logged. Thank you for helping us improve stability.',
        success_redirect: '',
      },
    },
  };

  const featureRequestForm: DomainFormSpec = {
    schema_version: '1.0',
    id: 'feature-request',
    public: {
      title: 'Suggest a Product Improvement',
      description: 'Tell us what capability would save your team time or unlock a new workflow.',
      submit_label: 'Submit Feature Idea',
      ui: {
        layout: 'stacked',
        theme: 'light',
        accent_color: cfg.accentColor,
      },
      fields: [
        {
          name: 'requester_name',
          type: 'text',
          label: 'Your Name',
          placeholder: 'Alex Rivera',
          required: true,
          min_length: 2,
          max_length: 120,
        },
        {
          name: 'email',
          type: 'email',
          label: 'Email Address',
          placeholder: 'alex@example.com',
          required: true,
          max_length: 254,
        },
        {
          name: 'category',
          type: 'select',
          label: 'Product Area',
          required: true,
          options: [
            { value: 'dashboard', label: 'Console & UI' },
            { value: 'api', label: 'REST API & Automation' },
            { value: 'performance', label: 'Performance & Caching' },
            { value: 'integrations', label: 'Integrations & Webhooks' },
          ],
        },
        {
          name: 'impact',
          type: 'radio',
          label: 'Workflow Impact',
          required: true,
          options: [
            { value: 'nice_to_have', label: 'Nice to have' },
            { value: 'important', label: 'Important for our team' },
            { value: 'blocker', label: 'Blocking adoption' },
          ],
        },
        {
          name: 'proposal',
          type: 'textarea',
          label: 'Describe Your Idea',
          placeholder: 'What problem are you solving and how should it work?',
          required: true,
          min_length: 15,
          max_length: 2500,
          rows: 4,
        },
      ],
    },
    private: {
      rate_limit: { max_requests: 6, window_sec: 300 },
      anti_spam: { honeypot: true, require_token: true, min_submit_sec: 2 },
      actions: buildActions(
        'feature_requests',
        `[{{host}}] Feature idea ({{category}}) from {{requester_name}}`,
        'email',
        cfg
      ),
      response: {
        mode: 'json',
        success_message: 'Feature suggestion recorded. Our product team reviews every idea.',
        success_redirect: '',
      },
    },
  };

  const css = `:root {
  --bg: #f8fafc;
  --surface: #ffffff;
  --ink: #0f172a;
  --muted: #475569;
  --border: #e2e8f0;
  --accent: ${cfg.accentColor};
}
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; background: var(--bg); color: var(--ink); font-family: ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; line-height: 1.6; }
a { color: inherit; text-decoration: none; }
.wrap { max-width: 1040px; margin: 0 auto; padding: 0 24px; }
header { border-bottom: 1px solid var(--border); background: var(--surface); }
.nav { height: 64px; display: flex; align-items: center; justify-content: space-between; gap: 16px; }
.brand { font-weight: 700; letter-spacing: -0.02em; }
.links { display: flex; align-items: center; gap: 18px; font-size: 14px; color: var(--muted); }
.links a.active, .links a:hover { color: var(--ink); font-weight: 600; }
.hero { padding: 48px 0 32px; }
h1 { font-size: clamp(1.9rem, 3.6vw, 2.75rem); letter-spacing: -0.03em; margin: 0 0 12px; }
.lead { color: var(--muted); font-size: 16px; max-width: 60ch; margin: 0; }
.grid-2 { display: grid; grid-template-columns: repeat(2, 1fr); gap: 24px; padding-bottom: 56px; }
@media (max-width: 820px) { .grid-2 { grid-template-columns: 1fr; } }
.card { background: var(--surface); border: 1px solid var(--border); border-radius: 12px; padding: 26px; }
.card h2 { margin: 0 0 8px; font-size: 18px; }
.card p { margin: 0 0 18px; font-size: 14px; color: var(--muted); }
.btn { display: inline-flex; align-items: center; justify-content: center; height: 38px; padding: 0 16px; border-radius: 8px; background: var(--accent); color: #fff; font-weight: 600; font-size: 13px; }
.mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; color: var(--accent); margin-bottom: 8px; }
footer { border-top: 1px solid var(--border); padding: 24px 0; font-size: 13px; color: var(--muted); }
`;

  const renderNav = (active: 'home' | 'bugs' | 'ideas') => `<header>
    <div class="wrap nav">
      <a class="brand" href="/">${safeName}</a>
      <nav class="links" aria-label="Support Navigation">
        <a href="/"${active === 'home' ? ' class="active"' : ''}>Overview</a>
        <a href="/bugs/"${active === 'bugs' ? ' class="active"' : ''}>Report a Bug</a>
        <a href="/ideas/"${active === 'ideas' ? ' class="active"' : ''}>Feature Ideas</a>
      </nav>
    </div>
  </header>`;

  const indexHtml = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${safeName} — Support &amp; Feedback Hub</title>
  <meta name="description" content="${safeTagline}" />
  <link rel="stylesheet" href="/assets/styles.css" />
</head>
<body>
  ${renderNav('home')}
  <main class="wrap">
    <section class="hero">
      <div class="mono">Multi-Form Support Portal</div>
      <h1>How can we help?</h1>
      <p class="lead">${safeTagline}</p>
    </section>

    <section class="grid-2">
      <article class="card">
        <div class="mono">Form ID: bug-report</div>
        <h2>Report a Technical Issue</h2>
        <p>Log reproducible bugs with severity and affected URL. Stored in the <code class="mono">bug_reports</code> collection.</p>
        <a class="btn" href="/bugs/">Open Bug Report Form</a>
      </article>

      <article class="card">
        <div class="mono">Form ID: feature-request</div>
        <h2>Suggest an Improvement</h2>
        <p>Propose new capabilities by product area and workflow impact. Stored in the <code class="mono">feature_requests</code> collection.</p>
        <a class="btn" href="/ideas/">Open Feature Request Form</a>
      </article>
    </section>
  </main>
  <footer>
    <div class="wrap">© ${safeName} · Bundles 2 declarative forms inside a single 1-inode ZIP archive.</div>
  </footer>
</body>
</html>
`;

  const bugsHtml = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Report a Bug — ${safeName}</title>
  <link rel="stylesheet" href="/assets/styles.css" />
</head>
<body>
  ${renderNav('bugs')}
  <main class="wrap" style="padding: 40px 24px 64px; max-width: 720px;">
    <div class="card">
      <papihost-form id="bug-report"></papihost-form>
    </div>
  </main>
  <footer>
    <div class="wrap">© ${safeName} · <a href="/">Back to Hub</a> · <a href="/ideas/">Suggest a Feature</a></div>
  </footer>
  <script defer src="/_forms/runtime.js"></script>
</body>
</html>
`;

  const ideasHtml = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Feature Ideas — ${safeName}</title>
  <link rel="stylesheet" href="/assets/styles.css" />
</head>
<body>
  ${renderNav('ideas')}
  <main class="wrap" style="padding: 40px 24px 64px; max-width: 720px;">
    <div class="card">
      <papihost-form id="feature-request"></papihost-form>
    </div>
  </main>
  <footer>
    <div class="wrap">© ${safeName} · <a href="/">Back to Hub</a> · <a href="/bugs/">Report a Bug</a></div>
  </footer>
  <script defer src="/_forms/runtime.js"></script>
</body>
</html>
`;

  return {
    files: {
      'index.html': indexHtml,
      'bugs/index.html': bugsHtml,
      'ideas/index.html': ideasHtml,
      'assets/styles.css': css,
      '.papihost/forms/bug-report.json': JSON.stringify(bugReportForm, null, 2) + '\n',
      '.papihost/forms/feature-request.json': JSON.stringify(featureRequestForm, null, 2) + '\n',
    },
    forms: [bugReportForm, featureRequestForm],
  };
}

function buildEditorialDocsHubSite(
  _sample: SampleSiteDefinition,
  c: NormalizedSampleCustomization
): { files: Record<string, string>; forms: DomainFormSpec[] } {
  const safeName = escapeHtml(c.siteName);
  const safeTagline = escapeHtml(c.tagline);
  const actions: FormAction[] = [{ type: 'save_db', collection: 'docs_feedback' }];
  if (c.enableEmail) {
    actions.push({
      type: 'send_email',
      to_alias: c.emailAlias,
      subject_template: `[${c.siteName}] Docs Feedback from {{name}}`,
    });
  }

  const feedbackForm: DomainFormSpec = {
    schema_version: '1.0',
    id: 'docs-feedback',
    public: {
      title: 'Documentation Feedback',
      description: 'Suggest a clarification, missing guide, or API example.',
      submit_label: 'Send Feedback',
      ui: {
        layout: 'stacked',
        theme: 'light',
        accent_color: c.accentColor,
      },
      fields: [
        { name: 'name', type: 'text', label: 'Your Name', required: true, max_length: 80 },
        { name: 'email', type: 'email', label: 'Email (optional)', required: false },
        {
          name: 'section',
          type: 'select',
          label: 'Documentation Section',
          required: true,
          options: [
            { value: 'getting-started', label: 'Getting Started' },
            { value: 'api-reference', label: 'API Reference' },
            { value: 'plugins', label: 'Plugins & Hooks' },
            { value: 'deployment', label: 'Deployment & Caching' },
          ],
        },
        {
          name: 'details',
          type: 'textarea',
          label: 'How can we improve this page?',
          required: true,
          min_length: 10,
          max_length: 2000,
        },
      ],
    },
    private: {
      anti_spam: { honeypot: true, min_submit_sec: 2, require_token: true },
      rate_limit: { max_requests: 8, window_sec: 300 },
      response: {
        mode: 'json',
        success_message: 'Thanks! Your documentation feedback has been logged for our editorial team.',
        success_redirect: '',
      },
      actions,
    },
  };

  const css = `:root{--accent:${c.accentColor};--bg:#f8fafc;--card:#ffffff;--ink:#0f172a;--muted:#475569;--line:#e2e8f0}
*{box-sizing:border-box}body{margin:0;font-family:system-ui,-apple-system,sans-serif;background:var(--bg);color:var(--ink);line-height:1.6}
header{background:var(--card);border-bottom:1px solid var(--line);padding:14px 24px}
nav{max-width:960px;margin:0 auto;display:flex;align-items:center;justify-content:space-between;gap:16px;flex-wrap:wrap}
nav a{color:var(--ink);text-decoration:none;font-size:14px;font-weight:500}
nav a.brand{font-weight:700;font-size:16px;color:var(--accent)}
.links{display:flex;gap:16px;align-items:center}
main{max-width:960px;margin:32px auto;padding:0 24px}
.card{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:24px;margin-bottom:20px}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:16px;margin:20px 0}
.kbd{font-size:12px;border:1px solid var(--line);border-radius:6px;padding:2px 6px;color:var(--muted);background:var(--bg)}
footer{max-width:960px;margin:40px auto;padding:20px 24px;border-top:1px solid var(--line);font-size:13px;color:var(--muted)}`;

  const nav = `<header><nav><a class="brand" href="/">${safeName}</a><div class="links"><a href="/docs/">Docs</a><a href="/docs/getting-started/">Quickstart</a><a href="/docs/api/">API</a><a href="/blog/">Blog</a><span class="kbd">⌘K Search</span></div></nav></header>`;
  const footer = `<footer>${safeName} · Built for 100p+ ZIP + SQLite CMS &amp; Site Search scale.</footer>`;

  const wrap = (title: string, body: string, withRuntime = false) => `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>${escapeHtml(title)} — ${safeName}</title>
  <link rel="stylesheet" href="/assets/styles.css" />${withRuntime ? '\n  <script defer src="/_forms/runtime.js"></script>' : ''}
</head>
<body>
  ${nav}
  <main>${body}</main>
  ${footer}
</body>
</html>\n`;

  const indexHtml = wrap(
    'Home',
    `<section class="card"><h1>${safeName}</h1><p>${safeTagline}</p><div class="grid">
      <div class="card"><h2><a href="/docs/getting-started/">Getting Started</a></h2><p>Deploy a 100+ page docs hub in one 1-inode ZIP archive.</p></div>
      <div class="card"><h2><a href="/docs/api/">API Reference</a></h2><p>Schema-validated endpoints, MCP tools, and webhook signatures.</p></div>
      <div class="card"><h2><a href="/blog/">Editorial Blog</a></h2><p>Pair static pages with content-collections-cms and RSS 2.0 feeds.</p></div>
    </div></section>
    <section class="card"><h2>Docs Feedback</h2><papihost-form id="docs-feedback"></papihost-form></section>`,
    true
  );

  const docsIndexHtml = wrap(
    'Documentation',
    `<article class="card"><h1>Documentation Hub</h1><p>Explore structured guides indexed automatically by <strong>sitemap-seo-suite</strong> and <strong>site-search-index</strong>.</p>
      <ul><li><a href="/docs/getting-started/">Getting Started Guide</a></li><li><a href="/docs/api/">API &amp; Hooks Reference</a></li></ul></article>`
  );

  const gettingStartedHtml = wrap(
    'Getting Started',
    `<article class="card"><h1>Getting Started</h1><p>Upload your site ZIP, enable <code>sitemap-seo-suite</code> and <code>site-search-index</code>, and press ⌘K to search across every nested page.</p>
      <div data-papihost-comments data-path="/docs/getting-started/"></div></article>`
  );

  const apiHtml = wrap(
    'API Reference',
    `<article class="card"><h1>API Reference</h1><p>All plugin routes are served under <code>/_plugins/&lt;slug&gt;/...</code> with strict capability isolation and circuit-breaker fault protection.</p>
      <div data-papihost-comments data-path="/docs/api/"></div></article>`
  );

  const blogHtml = wrap(
    'Blog',
    `<article class="card"><h1>Engineering Blog</h1><p>Publish new posts dynamically without re-uploading ZIP archives using <strong>content-collections-cms</strong>.</p>
      <p><a href="/_plugins/content-collections-cms/feed.xml">Subscribe via RSS 2.0</a></p></article>`
  );

  const notFoundHtml = wrap(
    'Page Not Found',
    `<section class="card"><h1>404 — Page Not Found</h1><p>The documentation page you requested could not be found. Try pressing ⌘K to search or return to the <a href="/docs/">documentation index</a>.</p></section>`
  );

  return {
    files: {
      'index.html': indexHtml,
      'docs/index.html': docsIndexHtml,
      'docs/getting-started/index.html': gettingStartedHtml,
      'docs/api/index.html': apiHtml,
      'blog/index.html': blogHtml,
      '404.html': notFoundHtml,
      'assets/styles.css': css,
      '.papihost/forms/docs-feedback.json': JSON.stringify(feedbackForm, null, 2) + '\n',
    },
    forms: [feedbackForm],
  };
}

function buildProgrammaticDirectoryKitSite(
  _sample: SampleSiteDefinition,
  c: NormalizedSampleCustomization
): { files: Record<string, string>; forms: DomainFormSpec[] } {
  const safeName = escapeHtml(c.siteName);
  const safeTagline = escapeHtml(c.tagline);
  const actions: FormAction[] = [{ type: 'save_db', collection: 'directory_submissions' }];
  if (c.enableEmail) {
    actions.push({
      type: 'send_email',
      to_alias: c.emailAlias,
      subject_template: `[${c.siteName}] New Directory Listing: {{listing_name}}`,
    });
  }

  const listingForm: DomainFormSpec = {
    schema_version: '1.0',
    id: 'directory-listing',
    public: {
      title: 'Submit a Directory Listing',
      description: 'Propose a new entry for our 1,000+ page programmatic catalog.',
      submit_label: 'Submit Listing',
      ui: {
        layout: 'two_column',
        theme: 'light',
        accent_color: c.accentColor,
      },
      fields: [
        { name: 'listing_name', type: 'text', label: 'Listing Name', required: true, max_length: 100 },
        { name: 'website_url', type: 'url', label: 'Website URL', required: true },
        {
          name: 'category',
          type: 'select',
          label: 'Directory Category',
          required: true,
          options: [
            { value: 'eu-cloud', label: 'EU Cloud Hosting' },
            { value: 'edge-cdn', label: 'Edge & CDN' },
            { value: 'analytics', label: 'Privacy Analytics' },
            { value: 'devtools', label: 'Developer Tools' },
          ],
        },
        { name: 'contact_email', type: 'email', label: 'Maintainer Email', required: true },
        {
          name: 'summary',
          type: 'textarea',
          label: 'Short Description',
          required: true,
          min_length: 15,
          max_length: 1200,
        },
      ],
    },
    private: {
      anti_spam: { honeypot: true, min_submit_sec: 2, require_token: true },
      rate_limit: { max_requests: 5, window_sec: 300 },
      response: {
        mode: 'json',
        success_message: 'Listing submitted! Approved entries publish directly to SQLite collections.',
        success_redirect: '',
      },
      actions,
    },
  };

  const css = `:root{--accent:${c.accentColor};--bg:#f8fafc;--card:#ffffff;--ink:#0f172a;--muted:#475569;--line:#e2e8f0}
*{box-sizing:border-box}body{margin:0;font-family:system-ui,-apple-system,sans-serif;background:var(--bg);color:var(--ink);line-height:1.6}
header{background:#0f172a;color:#f8fafc;padding:16px 24px}
nav{max-width:1040px;margin:0 auto;display:flex;align-items:center;justify-content:space-between;gap:16px;flex-wrap:wrap}
nav a{color:#e2e8f0;text-decoration:none;font-size:14px;font-weight:500}
nav a.brand{font-weight:700;font-size:16px;color:#ffffff}
.links{display:flex;gap:16px;align-items:center}
main{max-width:1040px;margin:32px auto;padding:0 24px}
.card{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:24px;margin-bottom:20px}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:16px;margin:20px 0}
.btn{display:inline-block;padding:10px 16px;border-radius:10px;background:var(--accent);color:#fff;text-decoration:none;font-weight:600;font-size:14px}
footer{max-width:1040px;margin:40px auto;padding:20px 24px;border-top:1px solid var(--line);font-size:13px;color:var(--muted)}`;

  const nav = `<header><nav><a class="brand" href="/">${safeName}</a><div class="links"><a href="/directory/">Browse Directory</a><a href="/directory/eu-cloud/">EU Cloud</a><a href="/directory/edge-cdn/">Edge &amp; CDN</a><a href="/submit/">Submit Listing</a></div></nav></header>`;
  const footer = `<footer>${safeName} · Engineered for 1,000p+ SQLite collections, FTS search, and batched cache warming.</footer>`;

  const wrap = (title: string, body: string, withRuntime = false) => `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>${escapeHtml(title)} — ${safeName}</title>
  <link rel="stylesheet" href="/assets/styles.css" />${withRuntime ? '\n  <script defer src="/_forms/runtime.js"></script>' : ''}
</head>
<body>
  ${nav}
  <main>${body}</main>
  ${footer}
</body>
</html>\n`;

  const indexHtml = wrap(
    'Directory Home',
    `<section class="card"><h1>${safeName}</h1><p>${safeTagline}</p>
      <p><a class="btn" href="/directory/">Explore Directory</a> <a class="btn" style="background:#0f172a;margin-left:8px" href="/submit/">Submit a Listing</a></p></section>
      <div class="grid">
        <div class="card"><h2><a href="/directory/eu-cloud/">EU Cloud Hosting</a></h2><p>GDPR-aligned European hosting and shared PHP stacks.</p></div>
        <div class="card"><h2><a href="/directory/edge-cdn/">Edge &amp; CDN</a></h2><p>Static page caching, prefix purges, and global POPs.</p></div>
        <div class="card"><h2>1,000+ Dynamic Entries</h2><p>Use <code>plugin_content_collections_cms_upsert</code> to publish thousands of directory entries directly from SQLite.</p></div>
      </div>`
  );

  const directoryHtml = wrap(
    'All Categories',
    `<section class="card"><h1>Directory Index</h1><p>Static category hubs paired with dynamic <code>/directory/&lt;slug&gt;/</code> pages rendered by <strong>content-collections-cms</strong> and warmed in batches by <strong>cache-warmer-edge</strong>.</p>
      <ul><li><a href="/directory/eu-cloud/">EU Cloud Hosting</a></li><li><a href="/directory/edge-cdn/">Edge &amp; CDN</a></li></ul></section>`
  );

  const euCloudHtml = wrap(
    'EU Cloud Hosting',
    `<article class="card"><h1>EU Cloud Hosting</h1><p>Curated European hosting providers supporting PHP 8.1+, SQLite, and deterministic static page caching.</p>
      <div data-papihost-comments data-path="/directory/eu-cloud/"></div></article>`
  );

  const edgeCdnHtml = wrap(
    'Edge & CDN',
    `<article class="card"><h1>Edge &amp; CDN</h1><p>High-throughput caching patterns with granular path/prefix invalidation via <code>cache_purge_path</code>.</p>
      <div data-papihost-comments data-path="/directory/edge-cdn/"></div></article>`
  );

  const submitHtml = wrap(
    'Submit Listing',
    `<section class="card"><h1>Submit a Directory Listing</h1><p>Submissions are validated with anti-spam protection and optionally guarded by <strong>forms-attachments-captcha</strong>.</p>
      <papihost-form id="directory-listing"></papihost-form></section>`,
    true
  );

  const notFoundHtml = wrap(
    'Listing Not Found',
    `<section class="card"><h1>404 — Listing Not Found</h1><p>This directory listing does not exist or was archived. <a href="/directory/">Browse all categories</a> or press ⌘K to search.</p></section>`
  );

  return {
    files: {
      'index.html': indexHtml,
      'directory/index.html': directoryHtml,
      'directory/eu-cloud/index.html': euCloudHtml,
      'directory/edge-cdn/index.html': edgeCdnHtml,
      'submit/index.html': submitHtml,
      '404.html': notFoundHtml,
      'assets/styles.css': css,
      '.papihost/forms/directory-listing.json': JSON.stringify(listingForm, null, 2) + '\n',
    },
    forms: [listingForm],
  };
}

export function buildSampleSiteFiles(
  sampleId: SampleSiteId,
  customization?: SampleSiteCustomization
): BuiltSampleSite {
  const sample = getSampleSiteById(sampleId);
  if (!sample) {
    throw new Error(`Unknown sample site "${sampleId}".`);
  }

  const normalized = sanitizeSampleCustomization(sample, customization);

  let built: { files: Record<string, string>; forms: DomainFormSpec[] };
  switch (sample.id) {
    case 'saas-waitlist':
      built = buildSaasWaitlistSite(sample, normalized);
      break;
    case 'agency-portfolio':
      built = buildAgencyPortfolioSite(sample, normalized);
      break;
    case 'event-rsvp':
      built = buildEventRsvpSite(sample, normalized);
      break;
    case 'support-hub':
      built = buildSupportHubSite(sample, normalized);
      break;
    case 'editorial-docs-hub':
      built = buildEditorialDocsHubSite(sample, normalized);
      break;
    case 'programmatic-directory-kit':
      built = buildProgrammaticDirectoryKitSite(sample, normalized);
      break;
  }

  // Authoritative schema validation on every generated form before packaging
  for (const form of built.forms) {
    const check = validateFormSpec(form);
    if (!check.ok) {
      throw new Error(
        `Sample "${sample.id}" form "${form.id}" failed v1.0 schema validation: ${check.errors.join(' ')}`
      );
    }
  }

  return {
    sample,
    customization: normalized,
    files: built.files,
    forms: built.forms,
    zipFileName: `${sample.id}-sample-site.zip`,
  };
}

export async function generateSampleSiteZipUint8Array(
  sampleId: SampleSiteId,
  customization?: SampleSiteCustomization
): Promise<{ built: BuiltSampleSite; bytes: Uint8Array }> {
  const built = buildSampleSiteFiles(sampleId, customization);
  const zip = new JSZip();

  // Deterministic sorted entry ordering and fixed UTC timestamp for reproducible archives
  const fixedDate = new Date('2026-01-01T00:00:00.000Z');
  const sortedPaths = Object.keys(built.files).sort();
  for (const filePath of sortedPaths) {
    zip.file(filePath, built.files[filePath], { date: fixedDate });
  }

  const bytes = await zip.generateAsync({
    type: 'uint8array',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 },
  });

  return { built, bytes };
}

export async function generateSampleSiteZipBlob(
  sampleId: SampleSiteId,
  customization?: SampleSiteCustomization
): Promise<{ built: BuiltSampleSite; blob: Blob }> {
  const { built, bytes } = await generateSampleSiteZipUint8Array(sampleId, customization);
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return {
    built,
    blob: new Blob([copy.buffer], { type: 'application/zip' }),
  };
}
