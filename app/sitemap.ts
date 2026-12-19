import type { MetadataRoute } from 'next';
import { isSeoIndexingEnabled } from '@/lib/server/seoConfig';

export const dynamic = 'force-dynamic';

export default function sitemap(): MetadataRoute.Sitemap {
  if (!isSeoIndexingEnabled()) {
    return [];
  }

  return [
    {
      url: 'https://applh.com/',
      lastModified: new Date(),
      changeFrequency: 'weekly',
      priority: 1,
    },
  ];
}
