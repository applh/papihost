import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SITE_APP_STARTER_MANIFEST,
  STARTER_PLUGIN_MANIFEST,
  expectedPluginNamespacePrefix,
  isValidPluginNamespacePrefix,
  normalizeSiteMountPrefix,
  resolveRemotePluginUrl,
  scanPhpPluginFiles,
  stripPhpCommentsAndStrings,
  validatePluginManifest,
  validateSiteAppArchiveFiles,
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

test('validatePluginManifest accepts SITE_APP_STARTER_MANIFEST (schema 1.1) and rejects invalid site configs', () => {
  const ok = validatePluginManifest(SITE_APP_STARTER_MANIFEST);
  assert.equal(ok.ok, true, `Unexpected errors: ${ok.errors.join('; ')}`);
  assert.ok(ok.normalized?.site);
  assert.equal(ok.normalized?.schema_version, '1.1');
  assert.equal(ok.normalized?.site?.docroot, 'site');
  assert.equal(ok.normalized?.site?.mount_prefix, '/api');
  assert.equal(ok.normalized?.site?.isolated_storage, 'per_domain');

  // Rejects site block without site_app capability, entry inside site.docroot, and reserved mount prefix
  const bad = validatePluginManifest({
    schema_version: '1.1',
    slug: 'bad-site-app',
    name: 'Bad Site App',
    version: '1.0.0',
    description: 'Violates Site App rules.',
    entry: 'site/plugin.php',
    capabilities: ['http_routes'],
    site: {
      docroot: 'site',
      mount_prefix: '/_forms',
      isolated_storage: 'per_domain',
    },
  });
  assert.equal(bad.ok, false);
  assert.ok(bad.errors.some((e) => e.includes('site_app')));
  assert.ok(bad.errors.some((e) => e.includes('outside site.docroot')));
  assert.ok(bad.errors.some((e) => e.includes('reserved')));

  // Reserved prefix checks in normalizeSiteMountPrefix
  const apiRes = normalizeSiteMountPrefix('/api/');
  assert.equal(apiRes.ok, true);
  if (apiRes.ok) assert.equal(apiRes.normalized, '/api');
  const bareApi = normalizeSiteMountPrefix('api');
  assert.equal(bareApi.ok, true);
  if (bareApi.ok) assert.equal(bareApi.normalized, '/api');
  assert.equal(normalizeSiteMountPrefix('/mcp').ok, false);
  assert.equal(normalizeSiteMountPrefix('/_plugins').ok, false);
  assert.equal(normalizeSiteMountPrefix('/').ok, false);
  assert.equal(normalizeSiteMountPrefix('/api/../bad').ok, false);
});

test('validateSiteAppArchiveFiles enforces strict static/PHP separation while allowing .papihost/forms/*.json', () => {
  const manifest = validatePluginManifest(SITE_APP_STARTER_MANIFEST).normalized!;
  const clean = validateSiteAppArchiveFiles(manifest, [
    'plugin.json',
    'plugin.php',
    'site/index.html',
    'site/assets/app.js',
    'site/assets/styles.css',
    'site/.papihost/forms/contact.json',
  ]);
  assert.equal(clean.ok, true, `Unexpected errors: ${clean.errors.join('; ')}`);
  assert.equal(clean.staticFilesCount, 3);
  assert.deepEqual(clean.detectedForms, ['contact']);

  const leakyPhp = validateSiteAppArchiveFiles(manifest, [
    'plugin.json',
    'plugin.php',
    'site/index.html',
    'site/shell.php',
    'site/.env',
  ]);
  assert.equal(leakyPhp.ok, false);
  assert.ok(leakyPhp.errors.some((e) => e.includes('shell.php')));
  assert.ok(leakyPhp.errors.some((e) => e.includes('.env')));

  const emptySite = validateSiteAppArchiveFiles(manifest, ['plugin.json', 'plugin.php']);
  assert.equal(emptySite.ok, false);
  assert.ok(emptySite.errors.some((e) => /at least one servable static file/i.test(e)));
});

test('validatePluginManifest supports schema 1.2 autoload.psr-4 scoping and rejects invalid prefixes or docroot overlaps', () => {
  assert.equal(expectedPluginNamespacePrefix('catalog-app'), 'PapiHostPlugin\\CatalogApp\\');
  assert.equal(expectedPluginNamespacePrefix('2fa-guard'), 'PapiHostPlugin\\P2faGuard\\');
  assert.equal(isValidPluginNamespacePrefix('catalog-app', 'PapiHostPlugin\\CatalogApp\\'), true);
  assert.equal(isValidPluginNamespacePrefix('catalog-app', 'PapiHostPlugin\\CatalogApp\\V2\\'), true);
  assert.equal(isValidPluginNamespacePrefix('catalog-app', 'PapiHostPlugin\\OtherApp\\'), false);

  const valid = validatePluginManifest({
    schema_version: '1.2',
    slug: 'catalog-app',
    name: 'Catalog App',
    version: '1.0.0',
    description: 'Multi-file Site App using managed PSR-4 autoloading.',
    entry: 'plugin.php',
    capabilities: ['site_app', 'http_routes', 'hooks'],
    hooks: ['front_site.after_render', 'domain.published'],
    site: { docroot: 'site', mount_prefix: '/api', isolated_storage: 'per_domain' },
    autoload: {
      'psr-4': {
        'PapiHostPlugin\\CatalogApp\\': 'src',
        'PapiHostPlugin\\CatalogApp\\V2\\': 'src/v2/',
      },
    },
  });
  assert.equal(valid.ok, true, `Unexpected errors: ${valid.errors.join('; ')}`);
  assert.deepEqual(valid.normalized?.autoload, {
    'psr-4': {
      'PapiHostPlugin\\CatalogApp\\': 'src/',
      'PapiHostPlugin\\CatalogApp\\V2\\': 'src/v2/',
    },
  });

  const invalid = validatePluginManifest({
    schema_version: '1.2',
    slug: 'catalog-app',
    name: 'Catalog App',
    version: '1.0.0',
    description: 'Violates PSR-4 namespace scoping and site.docroot isolation.',
    entry: 'plugin.php',
    capabilities: ['site_app'],
    site: { docroot: 'site', mount_prefix: '/api', isolated_storage: 'per_domain' },
    autoload: {
      'psr-4': {
        'PapiHostPlugin\\WrongSlug\\': 'src/',
        'PapiHostPlugin\\CatalogApp\\': 'site/php',
      },
    },
  });
  assert.equal(invalid.ok, false);
  assert.ok(invalid.errors.some((e) => e.includes('must be scoped under')));
  assert.ok(invalid.errors.some((e) => e.includes('must not overlap with site.docroot')));
});

test('scanPhpPluginFiles detects Reflection APIs, dynamic array/variable calls, internal core access, and manual spl_autoload_register without false positives on closures', () => {
  const cleanClosure = scanPhpPluginFiles({
    'plugin.php': `<?php
declare(strict_types=1);
use PapiHost\\Plugins\\PluginContext;
return static function (PluginContext $ctx): void {
    $helper = static fn(string $v): string => trim($v);
    $ctx->on('http.response_headers', static fn(array $h): array => array_merge($h, ['X-Test' => $helper('ok')]));
};`,
  });
  assert.equal(cleanClosure.ok, true);
  assert.equal(cleanClosure.risk_level, 'clean');
  assert.equal(cleanClosure.findings.length, 0);

  const risky = scanPhpPluginFiles({
    'plugin.php': `<?php
$fn = $_GET['op']($x);
$r = new ReflectionFunction('system');
$sec = new \\PapiHost\\Security([]);
spl_autoload_register(static function ($c) {});`,
  });
  assert.equal(risky.ok, true);
  assert.equal(risky.risk_level, 'high');
  const rules = new Set(risky.findings.map((f) => f.rule));
  assert.ok(rules.has('php.dynamic_variable_call'));
  assert.ok(rules.has('php.reflection_api'));
  assert.ok(rules.has('php.internal_core_access'));
  assert.ok(rules.has('php.spl_autoload_register'));
});


