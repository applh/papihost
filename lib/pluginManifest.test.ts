import test from 'node:test';
import assert from 'node:assert/strict';
import {
  STARTER_PLUGIN_MANIFEST,
  resolveRemotePluginUrl,
  scanPhpPluginFiles,
  stripPhpCommentsAndStrings,
  validatePluginManifest,
} from './pluginManifest';

test('validatePluginManifest accepts STARTER_PLUGIN_MANIFEST and normalizes defaults', () => {
  const res = validatePluginManifest(STARTER_PLUGIN_MANIFEST);
  assert.equal(res.ok, true, `Unexpected errors: ${res.errors.join('; ')}`);
  assert.equal(res.errors.length, 0);
  assert.ok(res.normalized);
  assert.equal(res.normalized.slug, 'hello-headers');
  assert.equal(res.normalized.schema_version, '1.0');
  assert.deepEqual(res.normalized.default_settings, { header_value: 'hello-from-plugin' });
});

test('validatePluginManifest accepts all 6 Sprint 2 capabilities, 5 runtime hooks, and safe asset route paths', () => {
  const res = validatePluginManifest({
    schema_version: '1.0',
    slug: 'scale-runtime-check',
    name: 'Scale Runtime Check',
    version: '1.0.0',
    description: 'Verifies additive Sprint 2 runtime capabilities and hooks.',
    entry: 'plugin.php',
    capabilities: [
      'http_routes',
      'hooks',
      'storage_sqlite',
      'domain_zip_manifest',
      'cache_purge_path',
      'mail_send',
      'http_outbound',
      'secret_ref',
    ],
    hooks: [
      'front_site.not_found',
      'seo.sitemap_urls',
      'seo.robots_txt',
      'cron.tick',
      'form.before_submit',
    ],
    routes: [{ method: 'GET', path: '/widget.js', auth: 'public' }],
  });

  assert.equal(res.ok, true, `Unexpected errors: ${res.errors.join('; ')}`);
  assert.equal(res.errors.length, 0);

  const traversalRoute = validatePluginManifest({
    schema_version: '1.0',
    slug: 'bad-route-check',
    name: 'Bad Route Check',
    version: '1.0.0',
    description: 'Must reject .. path traversal in routes.',
    entry: 'plugin.php',
    capabilities: ['http_routes'],
    routes: [{ method: 'GET', path: '/../secret.txt', auth: 'public' }],
  });
  assert.equal(traversalRoute.ok, false);
});

test('validatePluginManifest rejects invalid slug, unknown capability, mismatched MCP prefix, and missing http_routes capability', () => {
  const bad = validatePluginManifest({
    schema_version: '2.0',
    slug: 'BAD_SLUG!',
    name: 'A',
    version: 'not-semver',
    description: 'ok',
    entry: '../evil.php',
    capabilities: ['super_root'],
    routes: [{ method: 'GET', path: '/status' }],
    mcp_tools: [{ name: 'wrong_prefix_tool', description: 'Mismatch' }],
    settings_schema: [{ key: 'mode', label: 'Mode', type: 'select' }],
  });

  assert.equal(bad.ok, false);
  assert.equal(bad.normalized, null);
  assert.ok(bad.errors.some((e) => e.includes('schema_version')));
  assert.ok(bad.errors.some((e) => e.includes('slug')));
  assert.ok(bad.errors.some((e) => e.includes('version')));
  assert.ok(bad.errors.some((e) => e.includes('entry')));
  assert.ok(bad.errors.some((e) => e.includes('Unknown capability')));
  assert.ok(bad.errors.some((e) => e.includes('http_routes')));
  assert.ok(bad.errors.some((e) => e.includes('mcp_tools')));
  assert.ok(bad.errors.some((e) => e.includes('select')));
});

test('stripPhpCommentsAndStrings removes comments and quoted strings while preserving newlines and shell backticks', () => {
  const source = [
    '<?php',
    '// Do not call eval($x) or shell_exec("ls")',
    '/* block comment with system("id")',
    '   and exec("whoami") */',
    '$note = "never use eval() or passthru()";',
    "$single = 'or proc_open()';",
    '$real = `uname -a`;',
  ].join('\n');

  const stripped = stripPhpCommentsAndStrings(source);
  assert.equal(stripped.split('\n').length, source.split('\n').length);
  assert.equal(stripped.includes('eval'), false);
  assert.equal(stripped.includes('shell_exec'), false);
  assert.equal(stripped.includes('system'), false);
  assert.equal(stripped.includes('proc_open'), false);
  assert.ok(stripped.includes('`uname -a`'));
});

test('scanPhpPluginFiles blocks dangerous PHP calls and backticks, ignores comments/strings, and flags high/medium risks accurately', () => {
  const safeWithDocs = scanPhpPluginFiles({
    'plugin.php': `<?php
declare(strict_types=1);
// Never call eval() or shell_exec() inside a PapiHost plugin
$help = 'Avoid system(), passthru(), and exec() calls.';
return static function ($ctx): void {
    $ctx->on('http.response_headers', static fn(array $h): array => $h);
};`,
  });
  assert.equal(safeWithDocs.ok, true);
  assert.equal(safeWithDocs.blocked, false);
  assert.equal(safeWithDocs.risk_level, 'clean');
  assert.equal(safeWithDocs.findings.length, 0);
  assert.equal(safeWithDocs.files_scanned, 1);

  const unsafeCritical = scanPhpPluginFiles({
    'plugin.php': `<?php
$cmd = $_GET['c'] ?? 'id';
$a = eval($cmd);
$b = shell_exec($cmd);
$c = \`ls -la\`;`,
  });
  assert.equal(unsafeCritical.ok, false);
  assert.equal(unsafeCritical.blocked, true);
  assert.equal(unsafeCritical.risk_level, 'critical');
  const rules = new Set(unsafeCritical.findings.map((f) => f.rule));
  assert.ok(rules.has('php.eval'));
  assert.ok(rules.has('php.shell_exec'));
  assert.ok(rules.has('php.backtick'));

  const highOnly = scanPhpPluginFiles({
    'helper.php': `<?php
$obj = unserialize($raw);`,
  });
  assert.equal(highOnly.ok, true);
  assert.equal(highOnly.blocked, false);
  assert.equal(highOnly.risk_level, 'high');
  assert.ok(highOnly.findings.some((f) => f.rule === 'php.unserialize'));
});

test('resolveRemotePluginUrl resolves GitHub, GitLab, Bitbucket, Codeberg, and direct HTTPS .zip URLs', () => {
  const gh = resolveRemotePluginUrl(
    'https://github.com/acme/papihost-plugins/tree/v1.2.0/plugins/seo-redirects'
  );
  assert.equal(gh.ok, true);
  assert.equal(gh.sourceType, 'git');
  assert.equal(gh.provider, 'github');
  assert.equal(gh.branch, 'v1.2.0');
  assert.equal(gh.subpath, 'plugins/seo-redirects');
  assert.equal(gh.resolvedZipUrl, 'https://codeload.github.com/acme/papihost-plugins/zip/v1.2.0');

  const gl = resolveRemotePluginUrl(
    'https://gitlab.com/acme/plugins/-/tree/release-1/packages/headers'
  );
  assert.equal(gl.ok, true);
  assert.equal(gl.provider, 'gitlab');
  assert.equal(gl.branch, 'release-1');
  assert.equal(gl.subpath, 'packages/headers');
  assert.equal(
    gl.resolvedZipUrl,
    'https://gitlab.com/acme/plugins/-/archive/release-1/plugins-release-1.zip'
  );

  const bb = resolveRemotePluginUrl('https://bitbucket.org/acme/plugs/src/v2.0/my-plugin');
  assert.equal(bb.ok, true);
  assert.equal(bb.provider, 'bitbucket');
  assert.equal(bb.resolvedZipUrl, 'https://bitbucket.org/acme/plugs/get/v2.0.zip');
  assert.equal(bb.subpath, 'my-plugin');

  const cb = resolveRemotePluginUrl('https://codeberg.org/acme/plugs/src/tag/v1.0.0/sub');
  assert.equal(cb.ok, true);
  assert.equal(cb.provider, 'codeberg');
  assert.equal(cb.resolvedZipUrl, 'https://codeberg.org/acme/plugs/archive/v1.0.0.zip');
  assert.equal(cb.subpath, 'sub');

  const direct = resolveRemotePluginUrl('https://releases.example.com/security-headers-1.0.0.zip');
  assert.equal(direct.ok, true);
  assert.equal(direct.sourceType, 'zip_url');
  assert.equal(direct.provider, 'direct');
});

test('resolveRemotePluginUrl blocks insecure HTTP, credentials, path traversal, and SSRF targets', () => {
  const blockedCases = [
    'http://github.com/acme/plugin',
    'https://user:pass@github.com/acme/plugin',
    'https://localhost/plugin.zip',
    'https://127.0.0.1/plugin.zip',
    'https://169.254.169.254/latest/meta-data/plugin.zip',
    'https://10.0.0.5/internal.zip',
    'https://192.168.1.10/local.zip',
    'https://172.16.0.1/internal.zip',
    'https://example.com/not-a-zip-page',
  ];

  for (const url of blockedCases) {
    const res = resolveRemotePluginUrl(url);
    assert.equal(res.ok, false, `Expected URL to be rejected: ${url}`);
    assert.ok(res.error && res.error.length > 0);
  }

  const traversal = resolveRemotePluginUrl('https://github.com/acme/repo', 'main', '../secrets');
  assert.equal(traversal.ok, false);
  assert.match(traversal.error || '', /traversal/i);
});
