import test from 'node:test';
import assert from 'node:assert/strict';
import {
  filterDomainsList,
  isRestrictedIpLiteral,
  isValidFqdn,
  normalizeHostname,
  parseAliasesInput,
  validateDomainForm,
  validateProxyTargetUrl,
} from './domainValidation';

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

test('validateDomainForm validates both single_html and proxy modes cleanly', () => {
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
});

test('filterDomainsList filters by search query and mode', () => {
  const list = [
    { host: 'launch.example.com', aliases: ['www.launch.example.com'], mode: 'single_html' as const, proxy_target_url: null, notes: 'Promo' },
    { host: 'docs.example.com', aliases: [], mode: 'proxy' as const, proxy_target_url: 'https://docs.upstream.dev', notes: 'Docs mirror' },
  ];
  assert.equal(filterDomainsList(list, '', 'all').length, 2);
  assert.equal(filterDomainsList(list, '', 'proxy').length, 1);
  assert.equal(filterDomainsList(list, 'upstream', 'all').length, 1);
  assert.equal(filterDomainsList(list, 'promo', 'single_html').length, 1);
});
