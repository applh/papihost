/**
 * Shared canonical URL normalizers for PapiHost PHP hosts.
 *
 * Works identically in browser components and Node.js server routes so that
 * any host URL shape (`https://applh.com`, `https://applh.com/api.php`,
 * `https://applh.com/api`, `https://applh.com/api/health`,
 * `https://applh.com/index.php`, `https://applh.com/mcp`, or a subdirectory
 * installation like `https://example.com/sub/api.php`) resolves cleanly to:
 *   - Base site URL: `https://applh.com`
 *   - Direct PHP MCP URL: `https://applh.com/mcp`
 *   - Signed PHP API action URL: `https://applh.com/api.php?action=<action>`
 */

const KNOWN_LEAF_SUFFIXES = [
  /\/api\/[a-z0-9._-]+$/i,
  /\/api\.php$/i,
  /\/api$/i,
  /\/mcp\.php$/i,
  /\/mcp$/i,
  /\/index\.php$/i,
];

function stripKnownLeafPathname(pathname: string): string {
  let clean = pathname.replace(/\/+$/, '');
  for (const pattern of KNOWN_LEAF_SUFFIXES) {
    if (pattern.test(clean)) {
      clean = clean.replace(pattern, '');
      break;
    }
  }
  return clean.replace(/\/+$/, '');
}

/**
 * Normalizes any PapiHost host URL to its clean base URL (no trailing slash,
 * no `/api.php`, `/api/<action>`, `/mcp`, `/index.php`, or routing query params).
 */
export function deriveBaseSiteUrl(endpointUrl: string): string {
  const trimmed = (endpointUrl || '').trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    const basePath = stripKnownLeafPathname(parsed.pathname);
    return `${parsed.origin}${basePath}`;
  } catch {
    return trimmed
      .replace(/\?.*$/, '')
      .replace(/#.*$/, '')
      .replace(/\/+$/, '')
      .replace(/\/(?:api\/[a-z0-9._-]+|api\.php|api|mcp\.php|mcp|index\.php)$/i, '');
  }
}

/**
 * Derives the canonical direct PHP MCP endpoint (`https://<host>/mcp`) from
 * any stored host URL shape.
 */
export function deriveDirectMcpUrl(endpointUrl: string): string {
  const base = deriveBaseSiteUrl(endpointUrl);
  if (!base) return 'https://your-domain.com/mcp';
  return `${base}/mcp`;
}

/**
 * Builds the canonical signed PHP Agent API action URL:
 *   `<base>/api.php?action=<action>`
 *
 * Routed transparently by the 2-file `public/index.php` + `.htaccess`
 * FrontController and also backward-compatible with older hosts that still
 * serve a standalone `api.php` file.
 */
export function buildPhpApiActionUrl(endpointUrl: string, action: string): string {
  const parsed = new URL(endpointUrl.trim());
  const basePath = stripKnownLeafPathname(parsed.pathname);
  parsed.pathname = `${basePath}/api.php`;
  parsed.hash = '';
  parsed.searchParams.delete('__route');
  parsed.searchParams.set('action', action);
  return parsed.toString();
}
