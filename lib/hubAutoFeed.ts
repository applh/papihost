import {
  HUB_STANDARD_CATEGORIES,
  isValidHubSlug,
  normalizeHubTags,
  scanHubTextForSecrets,
  slugifyHubTitle,
  type HubSecretFinding,
  type HubStandardCategory,
  type HubStandardRecord,
  type HubStandardSeverity,
} from './agentHub';

export type AutoFeedSchedule = 'weekly' | 'daily' | 'on_push';

export interface AutoFeedTemplateConfig {
  mcpUrl: string;
  autofeedUrl: string;
  projectName: string;
  schedule: AutoFeedSchedule;
  hostId?: string;
}

export interface DistilledStandardInput {
  should_publish?: unknown;
  skip_reason?: unknown;
  slug?: unknown;
  title?: unknown;
  category?: unknown;
  severity?: unknown;
  tags?: unknown;
  summary?: unknown;
  content_markdown?: unknown;
  examples_markdown?: unknown;
  anti_patterns_markdown?: unknown;
  change_note?: unknown;
}

export interface NormalizedAutoFeedCandidate {
  should_publish: boolean;
  skip_reason: string;
  mode: 'create' | 'update' | 'skip';
  matched_existing_slug: string | null;
  expected_version?: number;
  secret_findings: HubSecretFinding[];
  standard: {
    slug: string;
    title: string;
    category: HubStandardCategory;
    severity: HubStandardSeverity;
    tags: string[];
    summary: string;
    content_markdown: string;
    examples_markdown: string;
    anti_patterns_markdown: string;
    change_note: string;
    author_project: string;
  } | null;
}

export const DEFAULT_MCP_URL = 'https://applh.com/mcp';

export const SAMPLE_AUTOFEED_NOTES = `Project: applh-site (PHP 8.2 on IONOS shared hosting)
Recent verified fixes from this sprint:
1. Switched SQLite journal mode from WAL to DELETE on NFS-mounted shared storage after seeing intermittent "database is locked" errors across PHP-FPM workers, and set PRAGMA busy_timeout = 5000.
2. Added explicit atomic temp-file + rename writes for JSON cache manifests so concurrent requests never read half-written JSON.
3. Confirmed php-src/tests/agent_hub_test.php passes cleanly after the change.`;

export function normalizeUrl(raw: string | undefined, fallback: string): string {
  const trimmed = (raw || '').trim().replace(/\/+$/, '');
  if (!trimmed) return fallback;
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return `https://${trimmed}`;
}

export function normalizeProjectName(raw: string | undefined): string {
  const cleaned = (raw || '')
    .trim()
    .replace(/[^a-zA-Z0-9._ -]+/g, '')
    .slice(0, 64);
  return cleaned || 'applh-project';
}

export function normalizeAutoFeedConfig(input: {
  mcpUrl?: string;
  autofeedUrl?: string;
  projectName?: string;
  schedule?: string;
  hostId?: string;
}): AutoFeedTemplateConfig {
  const schedule: AutoFeedSchedule =
    input.schedule === 'daily' || input.schedule === 'on_push' ? input.schedule : 'weekly';
  const hostId = (input.hostId || '').trim();
  return {
    mcpUrl: normalizeUrl(input.mcpUrl, DEFAULT_MCP_URL),
    autofeedUrl: normalizeUrl(input.autofeedUrl, 'https://your-papihost-console.run.app/api/hub/autofeed'),
    projectName: normalizeProjectName(input.projectName),
    schedule,
    hostId: hostId || undefined,
  };
}

export function buildAiStudioPromptSnippet(config: AutoFeedTemplateConfig): string {
  const safe = normalizeAutoFeedConfig(config);
  return `# Shared Knowledge Base Protocol (${safe.mcpUrl})

You are connected to the central PapiHost Agent Hub MCP server at:
- Endpoint: ${safe.mcpUrl}
- Project: ${safe.projectName}
- Auth: Server-side secret \`PAPIHOST_MCP_TOKEN\` (member-scoped Bearer token; never expose in browser code)

## 1. At the Start of Every Session
1. Read MCP resource \`papihost://standards/onboarding\` (admin-verified MUST/SHOULD rules only).
2. Call \`papihost_kb_search\` for the stack or feature you are working on before making architectural decisions.

## 2. Coding & Verification Discipline (PHP & Plugins)
- Follow verified standards from \`papihost://standards/onboarding\`, including \`php-core-static-utilities-and-psr4-hygiene\` (use \`Core\\*\` static facades, \`private function __construct()\` on static-only classes, and verify every \`Class::method()\` call), \`modular-domain-action-and-mcp-tool-groups\` (co-locate domain REST handlers, \`ToolSpec::def()\` schemas, write guards, and RBAC lists in \`src/Actions/*ActionGroup.php\` modules registered in \`ActionRegistry\`), and \`plugin-psr4-autoloading-and-version-isolation\` (use Schema 1.2 \`autoload.psr-4\` under \`PapiHostPlugin\\<PascalSlug>\\\` and interact only via \`PluginContext\`).
- Apply \`incremental-refactoring-tripwires-and-agent-friendly-patterns\`: before adding a feature to a file > ~700 lines or a dispatcher > ~25 arms (or duplicating infrastructure boilerplate a 3rd time), extract a small parity-tested seam first instead of deferring to big rewrites.
- Apply \`structured-agent-decision-prompts-with-pros-cons-and-recommendation\`: when asking the user to decide on a genuine trade-off, check existing standards first, batch related questions, and present 2-3 concrete options with concise pros, cons, reversibility, and one clearly justified recommendation.

## 3. After Solving a Reusable Problem or Milestone
Only publish when you have a **verified, reusable lesson** (bugfix with tests, hosting quirk, security pitfall, or performance win — never routine boilerplate):
1. Call \`papihost_kb_search\` first to check whether a standard already covers the topic.
2. If updating an existing standard, call \`papihost_kb_get\` and pass \`expected_version\` to avoid conflicts.
3. Strip all tokens, passwords, DSNs, and private hostnames (use placeholders).
4. Preview with \`papihost_kb_publish\` (\`dry_run: true\`, \`author_project: "${safe.projectName}"\`).
5. Publish live (\`dry_run: false\`) as a \`community\` draft for admin review.
6. Whenever an existing standard helped you, call \`papihost_kb_endorse\` (\`kind: "adopted"\`, \`project_name: "${safe.projectName}"\`).`;
}

export function buildGitHubActionYaml(config: AutoFeedTemplateConfig): string {
  const safe = normalizeAutoFeedConfig(config);
  const cronExpr = safe.schedule === 'daily' ? '0 3 * * *' : '0 7 * * 1';
  const scheduleComment =
    safe.schedule === 'daily' ? 'Daily at 03:00 UTC' : 'Every Monday at 07:00 UTC';

  const triggerBlock =
    safe.schedule === 'on_push'
      ? `on:\n  push:\n    branches: [main]\n  workflow_dispatch:`
      : `on:\n  schedule:\n    - cron: '${cronExpr}' # ${scheduleComment}\n  workflow_dispatch:`;

  const hostField = safe.hostId ? `,\n              hostId: "${safe.hostId}"` : '';

  return `# Save as .github/workflows/sync-applh-kb.yml
# Add one repository secret: PAPIHOST_MCP_TOKEN (member-scoped token from PapiHost Console)
name: Feed applh.com MCP Knowledge Base

${triggerBlock}

permissions:
  contents: read

jobs:
  distill-and-feed:
    runs-on: ubuntu-latest
    steps:
      - name: Checkout repository history
        uses: actions/checkout@v4
        with:
          fetch-depth: 25

      - name: Distill recent commits with Gemini & publish to Agent Hub
        env:
          PAPIHOST_MCP_TOKEN: \${{ secrets.PAPIHOST_MCP_TOKEN }}
          AUTOFEED_URL: "${safe.autofeedUrl}"
          PROJECT_NAME: "${safe.projectName}"
        run: |
          NOTES=$(git log -n 15 --no-merges --pretty=format:"- %h %s%n%b" | head -c 10000)
          if [ -z "$NOTES" ]; then
            echo "No recent commits to distill."
            exit 0
          fi

          PAYLOAD=$(node -e '
            const notes = process.argv[1];
            console.log(JSON.stringify({
              projectName: process.env.PROJECT_NAME,
              rawNotes: notes,
              dryRun: false${hostField}
            }));
          ' "$NOTES")

          curl --fail-with-body -sS -X POST "$AUTOFEED_URL" \\
            -H "Content-Type: application/json" \\
            -H "Authorization: Bearer $PAPIHOST_MCP_TOKEN" \\
            -d "$PAYLOAD"`;
}

export function buildWebhookCronSnippet(config: AutoFeedTemplateConfig): string {
  const safe = normalizeAutoFeedConfig(config);
  const intervalSeconds = safe.schedule === 'daily' ? 86400 : 604800;
  const hostLine = safe.hostId ? `,\n    "hostId": "${safe.hostId}"` : '';

  return `# Option 1 — One-shot test via curl (dryRun: true previews without writing)
curl -sS -X POST "${safe.autofeedUrl}" \\
  -H "Content-Type: application/json" \\
  -H "Authorization: Bearer \$PAPIHOST_MCP_TOKEN" \\
  -d '{
    "projectName": "${safe.projectName}",
    "rawNotes": "Paste recent release notes, incident fixes, or git log here...",
    "dryRun": true${hostLine}
  }'

# Option 2 — PapiHost ScheduleManager webhook payload (interval: ${intervalSeconds}s)
{
  "name": "Feed ${safe.projectName} KB",
  "url": "${safe.autofeedUrl}",
  "method": "POST",
  "interval_seconds": ${intervalSeconds},
  "headers": {
    "Content-Type": "application/json",
    "Authorization": "Bearer <YOUR_MEMBER_PAPIHOST_MCP_TOKEN>"
  },
  "payload": {
    "projectName": "${safe.projectName}",
    "rawNotes": "Scheduled summary from ${safe.projectName}",
    "dryRun": false${hostLine}
  }
}`;
}

function asTrimmedString(value: unknown, maxLen: number): string {
  if (typeof value !== 'string') return '';
  return value.trim().slice(0, maxLen);
}

export function sanitizeDistilledCandidate(
  raw: DistilledStandardInput,
  existingStandards: Array<Pick<HubStandardRecord, 'slug' | 'title' | 'version'>>,
  projectName: string
): NormalizedAutoFeedCandidate {
  const shouldPublish = raw.should_publish === true;
  const skipReason = asTrimmedString(raw.skip_reason, 320);

  if (!shouldPublish) {
    return {
      should_publish: false,
      skip_reason:
        skipReason || 'No novel, reusable engineering standard found in the provided notes.',
      mode: 'skip',
      matched_existing_slug: null,
      secret_findings: [],
      standard: null,
    };
  }

  const title = asTrimmedString(raw.title, 140);
  const summary = asTrimmedString(raw.summary, 400);
  const content = asTrimmedString(raw.content_markdown, 24000);
  const examples = asTrimmedString(raw.examples_markdown, 12000);
  const antiPatterns = asTrimmedString(raw.anti_patterns_markdown, 12000);
  const changeNote = asTrimmedString(raw.change_note, 280) || 'Automated distillation via Gemini Auto-Feed';

  if (title.length < 4 || summary.length < 10 || content.length < 20) {
    return {
      should_publish: false,
      skip_reason: 'Distilled draft did not meet minimum length requirements (title/summary/content).',
      mode: 'skip',
      matched_existing_slug: null,
      secret_findings: [],
      standard: null,
    };
  }

  const rawSlug = asTrimmedString(raw.slug, 80).toLowerCase();
  const slug = isValidHubSlug(rawSlug) ? rawSlug : slugifyHubTitle(title);

  const rawCategory = asTrimmedString(raw.category, 32).toLowerCase() as HubStandardCategory;
  const category: HubStandardCategory = HUB_STANDARD_CATEGORIES.includes(rawCategory)
    ? rawCategory
    : 'operations';

  const rawSeverity = asTrimmedString(raw.severity, 16).toLowerCase();
  const severity: HubStandardSeverity =
    rawSeverity === 'must' || rawSeverity === 'should' || rawSeverity === 'tip'
      ? rawSeverity
      : 'should';

  const tags = normalizeHubTags(raw.tags);

  const matchedExisting = existingStandards.find(
    (s) => s.slug.toLowerCase() === slug || s.title.trim().toLowerCase() === title.toLowerCase()
  );

  const finalSlug = matchedExisting ? matchedExisting.slug : slug;
  const candidateFields = {
    title,
    summary,
    content_markdown: content,
    examples_markdown: examples,
    anti_patterns_markdown: antiPatterns,
    change_note: changeNote,
  };
  const secretFindings = scanHubTextForSecrets(candidateFields);

  return {
    should_publish: true,
    skip_reason: '',
    mode: matchedExisting ? 'update' : 'create',
    matched_existing_slug: matchedExisting ? matchedExisting.slug : null,
    expected_version: matchedExisting ? matchedExisting.version : undefined,
    secret_findings: secretFindings,
    standard: {
      slug: finalSlug,
      title,
      category,
      severity,
      tags: tags.length > 0 ? tags : [category],
      summary,
      content_markdown: content,
      examples_markdown: examples,
      anti_patterns_markdown: antiPatterns,
      change_note: changeNote,
      author_project: normalizeProjectName(projectName),
    },
  };
}
