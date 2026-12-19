import type { MetadataRoute } from 'next';
import { isSeoIndexingEnabled } from '@/lib/server/seoConfig';

export const dynamic = 'force-dynamic';

export default function robots(): MetadataRoute.Robots {
  const seoEnabled = isSeoIndexingEnabled();

  if (!seoEnabled) {
    return {
      rules: [
        {
          userAgent: '*',
          disallow: '/',
        },
      ],
    };
  }

  return {
    rules: [
      {
        userAgent: '*',
        allow: '/',
        disallow: ['/api/', '/console'],
      },
    ],
    sitemap: 'https://applh.com/sitemap.xml',
    host: 'https://applh.com',
  };
}
