import test from 'node:test';
import assert from 'node:assert/strict';
import {
  encodeCompactEnvConfig,
  parseCompactEnvConfig,
  resolvePapiHostEnv,
} from './envConfig';
import {
  buildCompactConfigPayload,
  decodeCompactConfigToken,
  encodeCompactConfigToken,
} from '../../components/papihost/types';

test('encodes and parses phcfg_ base64url compact config with single host', () => {
  const token = encodeCompactEnvConfig({
    admin: 'my-strong-passcode',
    mcp: 'ph_mcp_example_token_12345',
    host: {
      name: 'applh.com (IONOS)',
      url: 'https://applh.com/api.php',
      key: 'pk_1234567890',
      secret: '0123456789abcdef0123456789abcdef',
    },
  });

  assert.ok(token.startsWith('phcfg_'));
  assert.equal(/\s/.test(token), false);

  const resolved = resolvePapiHostEnv({ PAPIHOST_CONFIG: token });
  assert.equal(resolved.compactConfigActive, true);
  assert.equal(resolved.adminPasscode, 'my-strong-passcode');
  assert.equal(resolved.mcpToken, 'ph_mcp_example_token_12345');
  assert.ok(resolved.encryptionSeed.length > 0, 'encryptionSeed should auto-derive from admin/mcp');
  assert.equal(resolved.hosts.length, 1);
  assert.equal(resolved.hosts[0].id, 'env-applh-com');
  assert.equal(resolved.hosts[0].name, 'applh.com (IONOS)');
  assert.equal(resolved.hosts[0].endpointUrl, 'https://applh.com/api.php');
  assert.equal(resolved.hosts[0].readOnly, false);
});

test('parses plain JSON PAPIHOST_CONFIG with multiple hosts', () => {
  const json = JSON.stringify({
    admin: 'admin-pass-99',
    mcp: 'ph_mcp_multi',
    key: 'explicit-encryption-key-32-chars-long',
    hosts: [
      {
        name: 'Primary IONOS',
        url: 'https://applh.com/api.php',
        key: 'pk_aaaa1111',
        secret: 'secret_aaaa111122223333',
      },
      {
        name: 'Staging OVH',
        url: 'https://staging.applh.com/api.php',
        key: 'pk_bbbb2222',
        secret: 'secret_bbbb111122223333',
        env: 'staging',
        ro: true,
      },
    ],
  });

  const resolved = resolvePapiHostEnv({ PAPIHOST_CONFIG: json });
  assert.equal(resolved.encryptionSeed, 'explicit-encryption-key-32-chars-long');
  assert.equal(resolved.hosts.length, 2);
  assert.equal(resolved.hosts[0].id, 'env-applh-com');
  assert.equal(resolved.hosts[1].id, 'env-staging-applh-com-2');
  assert.equal(resolved.hosts[1].environment, 'staging');
  assert.equal(resolved.hosts[1].readOnly, true);
});

test('returns empty defaults when PAPIHOST_CONFIG is unset', () => {
  const resolved = resolvePapiHostEnv({});

  assert.equal(resolved.compactConfigActive, false);
  assert.equal(resolved.compactDiagnostic.status, 'not_set');
  assert.equal(resolved.adminPasscode, '');
  assert.equal(resolved.mcpToken, '');
  assert.equal(resolved.encryptionSeed, '');
  assert.equal(resolved.hosts.length, 0);
});

test('fails closed safely on malformed PAPIHOST_CONFIG input', () => {
  assert.equal(parseCompactEnvConfig('not-valid-base64-or-json!!!'), null);
  assert.equal(parseCompactEnvConfig('{"host":{"url":"not-a-url"}}'), null);

  const resolved = resolvePapiHostEnv({ PAPIHOST_CONFIG: 'phcfg_invalid!!!' });
  assert.equal(resolved.compactConfigActive, false);
  assert.equal(resolved.adminPasscode, '');
  assert.equal(resolved.mcpToken, '');
  assert.equal(resolved.hosts.length, 0);
});

test('browser encodeCompactConfigToken round-trips cleanly into server resolvePapiHostEnv', () => {
  const token = encodeCompactConfigToken({
    admin: 'pass-é-1234',
    mcp: 'ph_mcp_roundtrip_999',
    hosts: [
      {
        name: 'applh.com (IONOS)',
        url: 'https://applh.com/api.php',
        key: 'pk_roundtrip123',
        secret: '0123456789abcdef0123456789abcdef',
      },
    ],
  });

  const resolved = resolvePapiHostEnv({ PAPIHOST_CONFIG: `"${token}"` });
  assert.equal(resolved.compactConfigActive, true);
  assert.equal(resolved.compactDiagnostic.status, 'valid');
  assert.equal(resolved.compactDiagnostic.format, 'phcfg');
  assert.equal(resolved.adminPasscode, 'pass-é-1234');
  assert.equal(resolved.mcpToken, 'ph_mcp_roundtrip_999');
  assert.equal(resolved.hosts.length, 1);
  assert.equal(resolved.hosts[0].id, 'env-applh-com');
  assert.equal(resolved.hosts[0].endpointUrl, 'https://applh.com/api.php');
});

test('supports field aliases and surfaces safe diagnostic messages on invalid config', () => {
  const aliased = JSON.stringify({
    admin_passcode: 'alias-pass-99',
    mcp_token: 'ph_mcp_alias',
    host: {
      name: 'Alias Host',
      endpointUrl: 'https://applh.com/api.php',
      api_key: 'pk_alias_1234',
      hmac_secret: '0123456789abcdef0123456789abcdef',
      read_only: true,
    },
  });
  const okRes = resolvePapiHostEnv({ PAPIHOST_CONFIG: aliased });
  assert.equal(okRes.compactDiagnostic.status, 'valid');
  assert.equal(okRes.hosts.length, 1);
  assert.equal(okRes.hosts[0].readOnly, true);

  const badRes = resolvePapiHostEnv({ PAPIHOST_CONFIG: '{"host":{"url":"not-a-url","key":"pk_1234","secret":"12345678"}}' });
  assert.equal(badRes.compactDiagnostic.status, 'invalid');
  assert.ok(badRes.compactDiagnostic.error?.includes('host.url'));
});

test('browser decodeCompactConfigToken decodes phcfg_ and JSON and re-encodes cleanly', () => {
  const originalToken = encodeCompactConfigToken({
    admin: 'adm-utf8-é-1234',
    mcp: 'ph_mcp_browser_decode_test',
    hosts: [
      {
        name: 'Primary Shared Host',
        url: 'https://example.com/api.php',
        key: 'pk_example1234',
        secret: '0123456789abcdef0123456789abcdef',
        env: 'staging',
        ro: true,
      },
    ],
  });

  const decoded = decodeCompactConfigToken(`"${originalToken}"`);
  assert.equal(decoded.ok, true);
  assert.equal(decoded.format, 'phcfg');
  assert.ok(decoded.config);
  assert.equal(decoded.config.admin, 'adm-utf8-é-1234');
  assert.equal(decoded.config.mcp, 'ph_mcp_browser_decode_test');
  assert.equal(decoded.config.hosts.length, 1);
  assert.equal(decoded.config.hosts[0].env, 'staging');
  assert.equal(decoded.config.hosts[0].ro, true);

  // Simulate editing admin passcode and re-exporting
  const updatedPayload = buildCompactConfigPayload({
    ...decoded.config,
    admin: 'new-rotated-passcode-99',
  });
  const reencoded = encodeCompactConfigToken(updatedPayload);
  const resolved = resolvePapiHostEnv({ PAPIHOST_CONFIG: reencoded });
  assert.equal(resolved.compactConfigActive, true);
  assert.equal(resolved.adminPasscode, 'new-rotated-passcode-99');
  assert.equal(resolved.mcpToken, 'ph_mcp_browser_decode_test');
  assert.equal(resolved.hosts.length, 1);
  assert.equal(resolved.hosts[0].readOnly, true);
  assert.equal(resolved.hosts[0].environment, 'staging');

  // Invalid input fails cleanly
  const bad = decodeCompactConfigToken('phcfg_not-valid!!!');
  assert.equal(bad.ok, false);
  assert.ok(bad.error);
});
