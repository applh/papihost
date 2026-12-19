import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_CONTACT_EMAIL,
  ContactSubmissionSchema,
  buildContactEnvelope,
  checkContactRateLimit,
  extractContactEmailsFromPhpConfig,
  resetContactRateLimiterForTests,
  resolveContactConfig,
  sanitizeEmailAddress,
  sanitizeSingleLine,
} from './contactConfig';

test('defaults contact from and to addresses to contact@applh.com', () => {
  const resolved = resolveContactConfig({ env: {}, phpConfigContent: null });
  assert.equal(resolved.from, DEFAULT_CONTACT_EMAIL);
  assert.equal(resolved.to, DEFAULT_CONTACT_EMAIL);
  assert.equal(resolved.fromSource, 'default');
  assert.equal(resolved.toSource, 'default');
});

test('prefers CONTACT_FROM_EMAIL and CONTACT_TO_EMAIL env vars over config.php and defaults', () => {
  const phpConfig = `<?php return ['contact' => ['from' => 'noreply@applh.com', 'to' => 'studio@applh.com']];`;
  const resolved = resolveContactConfig({
    env: {
      CONTACT_FROM_EMAIL: 'hello@applh.com',
      CONTACT_TO_EMAIL: 'founders@applh.com',
    },
    phpConfigContent: phpConfig,
  });

  assert.equal(resolved.from, 'hello@applh.com');
  assert.equal(resolved.to, 'founders@applh.com');
  assert.equal(resolved.fromSource, 'env');
  assert.equal(resolved.toSource, 'env');
});

test('falls back to php-src config.php values when env vars are unset', () => {
  const phpConfig = `<?php
return [
    'contact' => [
        'from' => getenv('CONTACT_FROM_EMAIL') ?: 'desk@applh.com',
        'to' => getenv('CONTACT_TO_EMAIL') ?: 'team@applh.com',
    ],
];`;

  const extracted = extractContactEmailsFromPhpConfig(phpConfig);
  assert.equal(extracted.from, 'desk@applh.com');
  assert.equal(extracted.to, 'team@applh.com');

  const resolved = resolveContactConfig({ env: {}, phpConfigContent: phpConfig });
  assert.equal(resolved.from, 'desk@applh.com');
  assert.equal(resolved.to, 'team@applh.com');
  assert.equal(resolved.fromSource, 'config.php');
  assert.equal(resolved.toSource, 'config.php');
});

test('blocks email header injection attempts with CR/LF characters', () => {
  assert.equal(sanitizeEmailAddress("attacker@example.com\r\nBcc: victim@example.com"), null);
  assert.equal(sanitizeEmailAddress("attacker@example.com\nCc: victim@example.com"), null);
  assert.equal(sanitizeEmailAddress('valid.user+tag@applh.com'), 'valid.user+tag@applh.com');
  assert.equal(sanitizeSingleLine("Claire\r\nBcc: bad@test.com", 100), 'Claire Bcc: bad@test.com');
});

test('validates contact form payloads and constructs safe mail envelopes', () => {
  const invalid = ContactSubmissionSchema.safeParse({
    name: 'A',
    email: 'not-an-email',
    message: 'Short',
  });
  assert.equal(invalid.success, false);

  const valid = ContactSubmissionSchema.safeParse({
    name: 'Camille Laurent',
    email: 'camille@example.org',
    organization: 'Atelier Nord',
    topic: 'formations',
    message: 'We would like to organize a hands-on AI product workshop for our engineering team.',
  });
  assert.equal(valid.success, true);

  if (valid.success) {
    const routing = resolveContactConfig({ env: {}, phpConfigContent: null });
    const envelope = buildContactEnvelope(valid.data, routing);
    assert.ok(envelope.referenceId.startsWith('APPLH-'));
    assert.equal(envelope.from, 'contact@applh.com');
    assert.equal(envelope.to, 'contact@applh.com');
    assert.equal(envelope.replyTo, 'camille@example.org');
    assert.ok(envelope.subject.includes('formations.ai.studio'));
  }
});

test('enforces sliding-window contact rate limits per IP', () => {
  resetContactRateLimiterForTests();
  const base = 1_700_000_000_000;
  for (let i = 0; i < 5; i++) {
    assert.equal(checkContactRateLimit('203.0.113.42', base + i * 1000).allowed, true);
  }
  const blocked = checkContactRateLimit('203.0.113.42', base + 6000);
  assert.equal(blocked.allowed, false);
  assert.ok(blocked.retryAfterSec > 0);
});
