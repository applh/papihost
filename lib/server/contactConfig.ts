import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { z } from 'zod';

import {
  CONTACT_TOPICS,
  DEFAULT_CONTACT_EMAIL,
  PUBLISHED_DOMAIN,
  type ContactTopicId,
} from '../contactTopics';

export { CONTACT_TOPICS, DEFAULT_CONTACT_EMAIL, PUBLISHED_DOMAIN, type ContactTopicId };

export type ContactRoutingSource = 'env' | 'config.php' | 'default';

export interface ResolvedContactConfig {
  from: string;
  to: string;
  fromSource: ContactRoutingSource;
  toSource: ContactRoutingSource;
}

const SAFE_EMAIL_REGEX = /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+$/;

/**
 * Validates an email address and blocks header-injection characters (CR/LF/NUL/controls).
 */
export function sanitizeEmailAddress(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 254) return null;
  if (/[\r\n\0\x00-\x1f\x7f]/.test(trimmed)) return null;
  if (!SAFE_EMAIL_REGEX.test(trimmed)) return null;
  return trimmed.toLowerCase();
}

/**
 * Strips CR/LF and control characters from single-line header fields (name, org, subject).
 */
export function sanitizeSingleLine(raw: string, maxLen: number): string {
  return raw
    .replace(/[\r\n\0\x00-\x1f\x7f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

/**
 * Safely extracts literal 'from' / 'to' email values from a PHP config.php file without executing PHP.
 */
export function extractContactEmailsFromPhpConfig(phpContent: string): {
  from: string | null;
  to: string | null;
} {
  let from: string | null = null;
  let to: string | null = null;

  const contactBlockMatch = phpContent.match(/'contact'\s*=>\s*\[([\s\S]*?)\]/);
  if (contactBlockMatch) {
    const block = contactBlockMatch[1];
    const blockFrom = block.match(/'from'\s*=>\s*[^,\n]*?['"]([^'"\r\n]+@[^'"\r\n]+)['"]/);
    const blockTo = block.match(/'to'\s*=>\s*[^,\n]*?['"]([^'"\r\n]+@[^'"\r\n]+)['"]/);
    from = sanitizeEmailAddress(blockFrom?.[1] ?? null);
    to = sanitizeEmailAddress(blockTo?.[1] ?? null);
  }

  if (!from) {
    const flatFrom = phpContent.match(
      /'(?:contact_from|mail_from|from)'\s*=>\s*[^,\n]*?['"]([^'"\r\n]+@[^'"\r\n]+)['"]/
    );
    from = sanitizeEmailAddress(flatFrom?.[1] ?? null);
  }

  if (!to) {
    const flatTo = phpContent.match(
      /'(?:contact_to|mail_to|to)'\s*=>\s*[^,\n]*?['"]([^'"\r\n]+@[^'"\r\n]+)['"]/
    );
    to = sanitizeEmailAddress(flatTo?.[1] ?? null);
  }

  return { from, to };
}

/**
 * Resolves contact form `from` and `to` addresses:
 * 1. Explicit environment variables (`CONTACT_FROM_EMAIL`/`MAIL_FROM`, `CONTACT_TO_EMAIL`/`MAIL_TO`)
 * 2. Optional `php-src/config/config.php` values (if configured locally)
 * 3. Default `contact@applh.com`
 */
export function resolveContactConfig(options?: {
  env?: Record<string, string | undefined>;
  phpConfigContent?: string | null;
}): ResolvedContactConfig {
  const env = options?.env ?? process.env;

  const envFrom =
    sanitizeEmailAddress(env.CONTACT_FROM_EMAIL) ??
    sanitizeEmailAddress(env.MAIL_FROM) ??
    sanitizeEmailAddress(env.APPLH_CONTACT_FROM);

  const envTo =
    sanitizeEmailAddress(env.CONTACT_TO_EMAIL) ??
    sanitizeEmailAddress(env.MAIL_TO) ??
    sanitizeEmailAddress(env.APPLH_CONTACT_TO);

  let phpConfig = { from: null as string | null, to: null as string | null };

  if (typeof options?.phpConfigContent === 'string') {
    phpConfig = extractContactEmailsFromPhpConfig(options.phpConfigContent);
  } else if (options?.phpConfigContent === undefined) {
    const defaultPhpConfigPath = path.resolve(process.cwd(), 'php-src', 'config', 'config.php');
    if (fs.existsSync(defaultPhpConfigPath)) {
      try {
        const content = fs.readFileSync(defaultPhpConfigPath, 'utf8');
        phpConfig = extractContactEmailsFromPhpConfig(content);
      } catch {
        // Ignore unreadable local php config
      }
    }
  }

  const from = envFrom ?? phpConfig.from ?? DEFAULT_CONTACT_EMAIL;
  const fromSource: ContactRoutingSource = envFrom
    ? 'env'
    : phpConfig.from
      ? 'config.php'
      : 'default';

  const to = envTo ?? phpConfig.to ?? DEFAULT_CONTACT_EMAIL;
  const toSource: ContactRoutingSource = envTo
    ? 'env'
    : phpConfig.to
      ? 'config.php'
      : 'default';

  return { from, to, fromSource, toSource };
}

export const ContactSubmissionSchema = z.object({
  name: z
    .string()
    .trim()
    .min(2, 'Please enter your name (at least 2 characters).')
    .max(120, 'Name must be 120 characters or fewer.'),
  email: z
    .string()
    .trim()
    .max(254, 'Email address is too long.')
    .refine((val) => sanitizeEmailAddress(val) !== null, {
      message: 'Please enter a valid email address.',
    }),
  organization: z
    .string()
    .trim()
    .max(120, 'Organization must be 120 characters or fewer.')
    .optional()
    .default(''),
  topic: z.enum(['studio', 'fraise', 'formations', 'partnership']).optional().default('studio'),
  message: z
    .string()
    .trim()
    .min(10, 'Please include a brief message (at least 10 characters).')
    .max(3000, 'Message must be 3,000 characters or fewer.'),
  website: z.string().max(200).optional().default(''),
});

export type ContactSubmissionInput = z.infer<typeof ContactSubmissionSchema>;

export interface ContactEnvelope {
  referenceId: string;
  receivedAt: string;
  from: string;
  to: string;
  replyTo: string;
  subject: string;
  topicLabel: string;
  senderName: string;
  organization: string;
  message: string;
}

export function buildContactEnvelope(
  input: ContactSubmissionInput,
  routing: ResolvedContactConfig
): ContactEnvelope {
  const safeName = sanitizeSingleLine(input.name, 120);
  const safeOrg = sanitizeSingleLine(input.organization || '', 120);
  const safeReplyTo = sanitizeEmailAddress(input.email) ?? DEFAULT_CONTACT_EMAIL;
  const topicMeta = CONTACT_TOPICS.find((t) => t.id === input.topic) ?? CONTACT_TOPICS[0];
  const subject = sanitizeSingleLine(`[applh.com] ${topicMeta.label} — ${safeName}`, 180);
  const referenceId = `APPLH-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;

  return {
    referenceId,
    receivedAt: new Date().toISOString(),
    from: routing.from,
    to: routing.to,
    replyTo: safeReplyTo,
    subject,
    topicLabel: topicMeta.label,
    senderName: safeName,
    organization: safeOrg,
    message: input.message.replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim(),
  };
}

// Lightweight sliding-window per-IP rate limiter (5 requests per 10 minutes)
const rateBuckets = new Map<string, number[]>();

export function checkContactRateLimit(
  clientKey: string,
  nowMs = Date.now(),
  maxRequests = 5,
  windowMs = 10 * 60 * 1000
): { allowed: boolean; retryAfterSec: number } {
  const key = clientKey || 'unknown';
  const cutoff = nowMs - windowMs;
  const recent = (rateBuckets.get(key) ?? []).filter((ts) => ts > cutoff);

  if (recent.length >= maxRequests) {
    const oldest = recent[0];
    const retryAfterSec = Math.max(1, Math.ceil((oldest + windowMs - nowMs) / 1000));
    rateBuckets.set(key, recent);
    return { allowed: false, retryAfterSec };
  }

  recent.push(nowMs);
  rateBuckets.set(key, recent);
  return { allowed: true, retryAfterSec: 0 };
}

export function resetContactRateLimiterForTests(): void {
  rateBuckets.clear();
}
