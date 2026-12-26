import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildZipFolderTree,
  filterDomainsList,
  isRestrictedIpLiteral,
  isValidFqdn,
  normalizeHostname,
  normalizeZipDocroot,
  parseAliasesInput,
  parseGitHubOrZipUrl,
  validateDomainForm,
  validateProxyTargetUrl,
} from './domainValidation.ts';

test('normalizeHostname strips scheme, port, path, and trailing dots', () => {
  assert.equal(normalizeHostname('HTTPS://Launch.Example.COM:443/hello'), 'launch.example.com');
  assert.equal(normalizeHostname('www.site.org.'), 'www.site.org');
});

test('isValidFqdn accepts valid domains and rejects traversal or bare labels', () => {
  assert.equal(isValidFqdn('launch.example.com'), true);
  assert.equal(isValidFqdn('a-b.sub.example.co.uk'), true);
  assert.equal(isValidFqdn('localhost'), false);
  assert.equal(isValidFqdn('../etc/passwd'), false);
  assert.equal(isValidFqdn('-bad.example.com'), false);
  assert.equal(isValidFqdn('bad..example.com'), false);
});

test('parseAliasesInput deduplicates, omits primary host, and reports invalid tokens', () => {
  const res = parseAliasesInput('www.a.com, a.com, m.a.com www.a.com invalid_host', 'a.com');
  assert.deepEqual(res.aliases, ['www.a.com', 'm.a.com']);
  assert.deepEqual(res.invalid, ['invalid_host']);
});

test('isRestrictedIpLiteral blocks loopback, RFC1918, metadata, CGNAT, and IPv6 local ranges', () => {
  assert.equal(isRestrictedIpLiteral('127.0.0.1'), true);
  assert.equal(isRestrictedIpLiteral('10.20.30.40'), true);
  assert.equal(isRestrictedIpLiteral('172.16.0.1'), true);
  assert.equal(isRestrictedIpLiteral('192.168.1.5'), true);
  assert.equal(isRestrictedIpLiteral('169.254.169.254'), true);
  assert.equal(isRestrictedIpLiteral('100.64.1.1'), true);
  assert.equal(isRestrictedIpLiteral('::1'), true);
  assert.equal(isRestrictedIpLiteral('::ffff:127.0.0.1'), true);
  assert.equal(isRestrictedIpLiteral('93.184.216.34'), false);
});

test('validateProxyTargetUrl enforces safe http/https URLs and blocks self-proxying', () => {
  const good = validateProxyTargetUrl('https://Upstream.Partner.org/app/', ['my-site.com']);
  assert.equal(good.ok, true);
  if (good.ok) {
    assert.equal(good.normalizedUrl, 'https://upstream.partner.org/app');
  }

  assert.equal(validateProxyTargetUrl('javascript:alert(1)').ok, false);
  assert.equal(validateProxyTargetUrl('http://127.0.0.1').ok, false);
  assert.equal(validateProxyTargetUrl('http://169.254.169.254/latest/meta-data').ok, false);
  assert.equal(validateProxyTargetUrl('https://user:pass@example.com').ok, false);
  assert.equal(validateProxyTargetUrl('https://example.com:8443').ok, false);
  assert.equal(validateProxyTargetUrl('https://my-site.com', ['my-site.com']).ok, false);
});

test('normalizeZipDocroot normalizes valid paths and rejects traversal, dotfiles, and __MACOSX', () => {
  assert.deepEqual(normalizeZipDocroot(''), { ok: true, normalized: '' });
  assert.deepEqual(normalizeZipDocroot('/'), { ok: true, normalized: '' });
  assert.deepEqual(normalizeZipDocroot('/site/dist/'), { ok: true, normalized: 'site/dist' });

  assert.equal(normalizeZipDocroot('../secret').ok, false);
  assert.equal(normalizeZipDocroot('site\\dist').ok, false);
  assert.equal(normalizeZipDocroot('C:/site/dist').ok, false);
  assert.equal(normalizeZipDocroot('site/.git').ok, false);
  assert.equal(normalizeZipDocroot('__MACOSX/site').ok, false);
  assert.equal(normalizeZipDocroot('site//dist').ok, false);
});

test('parseGitHubOrZipUrl parses GitHub repo, tree+subpath, release zip, direct HTTPS zip, and blocks unsafe URLs', () => {
  const repoRoot = parseGitHubOrZipUrl('https://github.com/acme/landing-page.git#readme');
  assert.equal(repoRoot.ok, true);
  if (repoRoot.ok) {
    assert.equal(repoRoot.sourceType, 'github');
    assert.equal(repoRoot.normalizedUrl, 'https://github.com/acme/landing-page');
    assert.equal(repoRoot.branch, null);
    assert.equal(repoRoot.suggestedSubpath, null);
  }

  const treeSub = parseGitHubOrZipUrl('https://github.com/acme/landing-page/tree/main/apps/web/dist');
  assert.equal(treeSub.ok, true);
  if (treeSub.ok) {
    assert.equal(treeSub.sourceType, 'github');
    assert.equal(treeSub.branch, 'main');
    assert.equal(treeSub.suggestedSubpath, 'apps/web/dist');
  }

  const directZip = parseGitHubOrZipUrl('https://cdn.example.org/releases/v2/site.zip');
  assert.equal(directZip.ok, true);
  if (directZip.ok) {
    assert.equal(directZip.sourceType, 'url');
    assert.equal(directZip.hostname, 'cdn.example.org');
  }

  assert.equal(parseGitHubOrZipUrl('http://cdn.example.org/site.zip').ok, false);
  assert.equal(parseGitHubOrZipUrl('https://127.0.0.1/site.zip').ok, false);
  assert.equal(parseGitHubOrZipUrl('https://169.254.169.254/latest/site.zip').ok, false);
  assert.equal(parseGitHubOrZipUrl('https://user:pass@cdn.example.org/site.zip').ok, false);
  assert.equal(parseGitHubOrZipUrl('https://cdn.example.org:8443/site.zip').ok, false);
  assert.equal(parseGitHubOrZipUrl('https://github.com/acme/repo/releases/tag/v1').ok, false);
  assert.equal(parseGitHubOrZipUrl('https://my-site.com/site.zip', '', ['my-site.com']).ok, false);
});

test('buildZipFolderTree detects candidate docroots, matches GitHub subpath, warns on executables, and rejects Zip Slip', () => {
  const tree = buildZipFolderTree(
    [
      { path: 'repo-main/', dir: true },
      { path: 'repo-main/README.md', size: 120 },
      { path: 'repo-main/dist/', dir: true },
      { path: 'repo-main/dist/index.html', size: 1024 },
      { path: 'repo-main/dist/assets/app.js', size: 4096 },
      { path: 'repo-main/dist/shell.php', size: 512 },
      { path: 'repo-main/docs/index.html', size: 800 },
      { path: 'repo-main/.env', size: 64 },
      { path: '__MACOSX/repo-main/._index.html', size: 100 },
    ],
    { suggestedSubpath: 'docs' }
  );

  assert.equal(tree.ok, true);
  assert.equal(tree.servable_files, 4);
  assert.equal(tree.skipped_executables_count, 2); // shell.php + .env
  assert.equal(tree.skipped_macos_count, 1);
  assert.equal(tree.suggested_docroot, 'repo-main/docs');
  assert.deepEqual(tree.candidate_docroots, ['repo-main/docs', 'repo-main/dist']);
  assert.ok(tree.warnings.length >= 2);

  // Without suggestedSubpath, preferred build folder `dist` wins over `docs`
  const defaultTree = buildZipFolderTree([
    { path: 'repo-main/docs/index.html', size: 800 },
    { path: 'repo-main/dist/index.html', size: 1024 },
  ]);
  assert.equal(defaultTree.suggested_docroot, 'repo-main/dist');

  // Zip Slip entry fails closed
  const evilTree = buildZipFolderTree([
    { path: 'site/index.html', size: 100 },
    { path: '../../etc/passwd', size: 50 },
  ]);
  assert.equal(evilTree.ok, false);
  assert.ok(evilTree.errors.length >= 1);
});

test('validateDomainForm validates single_html, proxy, and zip_site modes cleanly', () => {
  const singleOk = validateDomainForm(
    {
      host: 'launch.example.com',
      mode: 'single_html',
      enabled: true,
      aliasesText: 'www.launch.example.com',
      canonicalRedirect: true,
      cachePublic: true,
      cacheTtlSec: 3600,
      seoAllowBots: true,
      html: '<!doctype html><html><body>Hi</body></html>',
      proxyTargetUrl: '',
      proxyPathMode: 'passthrough',
      proxyRewriteRedirects: true,
      proxyTimeoutSec: 12,
      proxyMaxBytes: 5 * 1024 * 1024,
      notes: 'Landing page',
    },
    { requireHtml: true }
  );
  assert.equal(singleOk.ok, true);
  assert.equal(singleOk.normalizedHost, 'launch.example.com');
  assert.deepEqual(singleOk.normalizedAliases, ['www.launch.example.com']);

  const proxyBad = validateDomainForm({
    host: 'proxy.example.com',
    mode: 'proxy',
    enabled: true,
    aliasesText: '',
    canonicalRedirect: true,
    cachePublic: false,
    cacheTtlSec: 0,
    seoAllowBots: false,
    html: '',
    proxyTargetUrl: 'http://192.168.1.1',
    proxyPathMode: 'passthrough',
    proxyRewriteRedirects: true,
    proxyTimeoutSec: 12,
    proxyMaxBytes: 5 * 1024 * 1024,
    notes: '',
  });
  assert.equal(proxyBad.ok, false);
  assert.ok(proxyBad.errors.length >= 1);

  const zipOk = validateDomainForm(
    {
      host: 'static.example.com',
      mode: 'zip_site',
      enabled: true,
      aliasesText: 'www.static.example.com',
      canonicalRedirect: true,
      cachePublic: true,
      cacheTtlSec: 3600,
      seoAllowBots: true,
      html: '',
      proxyTargetUrl: '',
      proxyPathMode: 'passthrough',
      proxyRewriteRedirects: true,
      proxyTimeoutSec: 12,
      proxyMaxBytes: 5 * 1024 * 1024,
      zipDocroot: '/repo-main/dist/',
      zipSpaFallback: true,
      notes: 'Static SPA',
    },
    { requireZipArchive: true, hasZipArchive: true }
  );
  assert.equal(zipOk.ok, true);
  assert.equal(zipOk.normalizedZipDocroot, 'repo-main/dist');

  const zipMissing = validateDomainForm(
    {
      host: 'static.example.com',
      mode: 'zip_site',
      enabled: true,
      aliasesText: '',
      canonicalRedirect: true,
      cachePublic: true,
      cacheTtlSec: 3600,
      seoAllowBots: false,
      html: '',
      proxyTargetUrl: '',
      proxyPathMode: 'passthrough',
      proxyRewriteRedirects: true,
      proxyTimeoutSec: 12,
      proxyMaxBytes: 5 * 1024 * 1024,
      zipDocroot: '../bad',
      notes: '',
    },
    { requireZipArchive: true, hasZipArchive: false }
  );
  assert.equal(zipMissing.ok, false);
  assert.ok(zipMissing.errors.length >= 2);
});

test('filterDomainsList filters by search query and mode including zip_site metadata', () => {
  const list = [
    {
      host: 'launch.example.com',
      aliases: ['www.launch.example.com'],
      mode: 'single_html' as const,
      proxy_target_url: null,
      notes: 'Promo',
    },
    {
      host: 'docs.example.com',
      aliases: [],
      mode: 'proxy' as const,
      proxy_target_url: 'https://docs.upstream.dev',
      notes: 'Docs mirror',
    },
    {
      host: 'app.example.com',
      aliases: [],
      mode: 'zip_site' as const,
      proxy_target_url: null,
      zip_docroot: 'repo-main/dist',
      zip_source_url: 'https://github.com/acme/web-app',
      notes: 'Marketing bundle',
    },
  ];
  assert.equal(filterDomainsList(list, '', 'all').length, 3);
  assert.equal(filterDomainsList(list, '', 'proxy').length, 1);
  assert.equal(filterDomainsList(list, '', 'zip_site').length, 1);
  assert.equal(filterDomainsList(list, 'upstream', 'all').length, 1);
  assert.equal(filterDomainsList(list, 'github.com/acme', 'zip_site').length, 1);
  assert.equal(filterDomainsList(list, 'repo-main/dist', 'all').length, 1);
  assert.equal(filterDomainsList(list, 'promo', 'single_html').length, 1);
});

test('buildZipFolderTree recognizes .papihost/forms/*.json as detected_forms without dotfile warnings while still blocking executables', () => {
  const tree = buildZipFolderTree([
    { path: 'index.html', size: 1200 },
    { path: '.papihost/', dir: true },
    { path: '.papihost/forms/', dir: true },
    { path: '.papihost/forms/contact.json', size: 950 },
    { path: 'sites/landing/', dir: true },
    { path: 'sites/landing/index.html', size: 800 },
    { path: 'sites/landing/.papihost/forms/waitlist.json', size: 700 },
    { path: '.papihost/forms/evil.php', size: 120 },
    { path: '.papihost/secret.txt', size: 64 },
  ]);

  assert.equal(tree.ok, true);
  assert.equal(tree.detected_forms_count, 2);
  assert.deepEqual(
    tree.detected_forms.map((f) => ({ id: f.id, docroot: f.docroot })),
    [
      { id: 'contact', docroot: '' },
      { id: 'waitlist', docroot: 'sites/landing' },
    ]
  );
  assert.equal(tree.skipped_executables_count, 1);
  assert.deepEqual(tree.skipped_executables, ['.papihost/forms/evil.php']);
  assert.equal(tree.skipped_dotfiles_count, 1);
});

test('validateDomainForm validates plugin_site mode (slug, semver, reserved mount prefix, and deploy mode)', () => {
  const base = {
    host: 'notes.example.com',
    mode: 'plugin_site' as const,
    enabled: true,
    aliasesText: 'www.notes.example.com',
    canonicalRedirect: true,
    cachePublic: true,
    cacheTtlSec: 3600,
    seoAllowBots: true,
    html: '',
    proxyTargetUrl: '',
    proxyPathMode: 'passthrough' as const,
    proxyRewriteRedirects: true,
    proxyTimeoutSec: 8,
    proxyMaxBytes: 5 * 1024 * 1024,
    notes: 'Site App domain',
  };

  const okBind = validateDomainForm({
    ...base,
    pluginSlug: 'Site-App-Starter',
    pluginVersion: '1.0.0',
    pluginMountPrefix: '/api/',
    pluginIsolatedStorage: 'per_domain',
    pluginDynamicFallback: true,
  });
  assert.equal(okBind.ok, true, `Unexpected errors: ${okBind.errors.join('; ')}`);
  assert.equal(okBind.normalizedPluginSlug, 'site-app-starter');
  assert.equal(okBind.normalizedPluginMountPrefix, '/api');

  const badBind = validateDomainForm({
    ...base,
    pluginSlug: 'BAD_SLUG!',
    pluginVersion: 'not-semver',
    pluginMountPrefix: '/mcp',
  });
  assert.equal(badBind.ok, false);
  assert.ok(badBind.errors.some((e) => /plugin slug/i.test(e)));
  assert.ok(badBind.errors.some((e) => e.includes('SemVer')));
  assert.ok(badBind.errors.some((e) => e.includes('reserved')));

  // Deploy mode allows empty pluginSlug because slug comes from uploaded ZIP manifest
  const okDeploy = validateDomainForm(
    {
      ...base,
      pluginSlug: '',
      pluginMountPrefix: '/api',
    },
    { requirePluginSlug: false }
  );
  assert.equal(okDeploy.ok, true, `Unexpected deploy errors: ${okDeploy.errors.join('; ')}`);

  // filterDomainsList matches plugin_site mode and plugin_slug search
  const list = [
    {
      host: 'notes.example.com',
      aliases: [],
      mode: 'plugin_site' as const,
      proxy_target_url: null,
      plugin_slug: 'site-app-starter',
      plugin_version: '1.0.0',
      notes: 'Notes app',
    },
  ];
  assert.equal(filterDomainsList(list, '', 'plugin_site').length, 1);
  assert.equal(filterDomainsList(list, 'site-app-starter', 'all').length, 1);
  assert.equal(filterDomainsList(list, '', 'zip_site').length, 0);
});


