import { NextResponse } from 'next/server';
import { z } from 'zod';
import {
  jsonError,
  parseValidatedJson,
  withAdminRoute,
} from '@/lib/server/apiMiddleware';
import { buildPhpSrcZip } from '@/lib/server/phpSrc';

export const runtime = 'nodejs';

const FormAliasKeySchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9][a-z0-9_-]{0,63}$/, 'Alias must match ^[a-z0-9][a-z0-9_-]{0,63}$');

const DownloadConfigSchema = z
  .object({
    apiKey: z.string().min(8).max(200).optional(),
    hmacSecret: z.string().min(16).max(256).optional(),
    mcpToken: z.string().min(16).max(256).optional(),
    siteRoot: z.enum(['self_site', 'public_html', 'parent']).optional().default('self_site'),
    readOnly: z.boolean().optional().default(false),
    allowDbWrites: z.boolean().optional().default(false),
    contactFrom: z.string().email().max(254).optional(),
    contactTo: z.string().email().max(254).optional(),
    seoIndexing: z.boolean().optional().default(false),
    mailRateLimitPerHour: z.number().int().min(1).max(500).optional().default(30),
    mailAllowedDomains: z.array(z.string().max(120)).max(50).optional().default([]),
    workspaceQuotaMb: z.number().int().min(1).max(250).optional().default(25),
    formEmailAliases: z
      .array(
        z.object({
          alias: FormAliasKeySchema,
          email: z.union([z.literal(''), z.string().trim().email().max(254)]).optional().default(''),
        })
      )
      .max(30)
      .optional(),
    formWebhookAliases: z
      .array(
        z.object({
          alias: FormAliasKeySchema,
          url: z
            .string()
            .trim()
            .url()
            .max(1024)
            .refine((val) => val.toLowerCase().startsWith('https://'), {
              message: 'Webhook alias URL must use https://',
            }),
          secret: z.string().max(256).optional().default(''),
        })
      )
      .max(30)
      .optional(),
  })
  .optional();

export const POST = withAdminRoute(async (req) => {
  const parsed = await parseValidatedJson(req, DownloadConfigSchema, {
    allowEmpty: true,
    invalidJsonMessage: 'Invalid archive configuration.',
    fallbackValidationMessage: 'Invalid archive configuration.',
  });
  if (!parsed.ok) return parsed.response;

  try {
    const zipBuffer = await buildPhpSrcZip(parsed.data);
    return new NextResponse(new Uint8Array(zipBuffer), {
      status: 200,
      headers: {
        'Content-Type': 'application/zip',
        'Content-Disposition': 'attachment; filename="papihost-php-src.zip"',
        'Cache-Control': 'no-store',
      },
    });
  } catch {
    return jsonError('Failed to generate php-src zip archive.', 500);
  }
});
