import StudioLandingPage from '@/components/landing/StudioLandingPage';
import { resolveContactConfig } from '@/lib/server/contactConfig';
import { isSeoIndexingEnabled } from '@/lib/server/seoConfig';

export const dynamic = 'force-dynamic';

export default function HomePage() {
  const contactConfig = resolveContactConfig();
  const seoEnabled = isSeoIndexingEnabled();

  const jsonLd = {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'Organization',
        '@id': 'https://applh.com/#organization',
        name: 'applh.com',
        alternateName: 'applh AI Startup Studio',
        url: 'https://applh.com/',
        email: contactConfig.to,
        description:
          'applh.com is an independent AI startup studio building applied AI web products and hands-on learning ecosystems, including fraise.ai.studio and formations.ai.studio.',
        subOrganization: [
          {
            '@type': 'Organization',
            name: 'fraise.ai.studio',
            url: 'https://fraise.ai.studio/',
            description:
              'Applied AI product lab crafting focused generative software products for everyday creative and operational workflows.',
          },
          {
            '@type': 'Organization',
            name: 'formations.ai.studio',
            url: 'https://formations.ai.studio/',
            description:
              'Hands-on AI training, technical workshops, and practical curricula helping teams and builders ship production AI systems.',
          },
        ],
      },
      {
        '@type': 'WebSite',
        '@id': 'https://applh.com/#website',
        url: 'https://applh.com/',
        name: 'applh.com — AI Startup Studio',
        publisher: { '@id': 'https://applh.com/#organization' },
        inLanguage: 'en',
      },
      {
        '@type': 'ContactPage',
        '@id': 'https://applh.com/#contact',
        url: 'https://applh.com/#contact',
        name: 'Contact applh.com AI Startup Studio',
        isPartOf: { '@id': 'https://applh.com/#website' },
        about: { '@id': 'https://applh.com/#organization' },
      },
    ],
  };

  return (
    <>
      {seoEnabled && (
        <script
          type="application/ld+json"
          // Safe static/server-resolved JSON-LD with closing script tag escaped
          dangerouslySetInnerHTML={{
            __html: JSON.stringify(jsonLd).replace(/</g, '\\u003c'),
          }}
        />
      )}
      <StudioLandingPage
        contactTo={contactConfig.to}
        contactFrom={contactConfig.from}
      />
    </>
  );
}
