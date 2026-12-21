import type { Metadata, Viewport } from 'next';
import { JetBrains_Mono, Plus_Jakarta_Sans, Public_Sans } from 'next/font/google';
import { isSeoIndexingEnabled } from '@/lib/server/seoConfig';
import './globals.css';

const plusJakartaSans = Plus_Jakarta_Sans({
  subsets: ['latin'],
  weight: ['500', '600', '700'],
  variable: '--font-display',
});

const publicSans = Public_Sans({
  subsets: ['latin'],
  weight: ['400', '500', '600'],
  variable: '--font-sans',
});

const jetbrainsMono = JetBrains_Mono({
  subsets: ['latin'],
  weight: ['400', '500'],
  variable: '--font-mono',
});

const SITE_URL = 'https://applh.com';
const SITE_TITLE = 'applh.com — AI Startup Studio & Applied AI Ventures';
const SITE_DESCRIPTION =
  'applh.com is an independent AI startup studio building applied AI web products and training ecosystems, including fraise.ai.studio and formations.ai.studio.';

export const viewport: Viewport = {
  themeColor: '#0f172a',
  width: 'device-width',
  initialScale: 1,
};

export async function generateMetadata(): Promise<Metadata> {
  const seoEnabled = isSeoIndexingEnabled();

  return {
    metadataBase: new URL(SITE_URL),
    title: {
      default: SITE_TITLE,
      template: '%s | applh.com',
    },
    description: SITE_DESCRIPTION,
    applicationName: 'applh.com',
    authors: [{ name: 'applh.com AI Startup Studio', url: SITE_URL }],
    creator: 'applh.com',
    publisher: 'applh.com',
    alternates: {
      canonical: '/',
    },
    robots: seoEnabled
      ? {
          index: true,
          follow: true,
          googleBot: {
            index: true,
            follow: true,
            'max-image-preview': 'large',
            'max-snippet': -1,
          },
        }
      : {
          index: false,
          follow: false,
          noarchive: true,
          nosnippet: true,
          noimageindex: true,
          googleBot: {
            index: false,
            follow: false,
            noimageindex: true,
          },
        },
    openGraph: {
      type: 'website',
      locale: 'en_US',
      url: SITE_URL,
      siteName: 'applh.com',
      title: SITE_TITLE,
      description: SITE_DESCRIPTION,
      images: [
        {
          url: '/images/applh-studio-hero.jpg',
          width: 1280,
          height: 720,
          alt: 'applh.com AI Startup Studio architectural workspace',
        },
      ],
    },
    twitter: {
      card: 'summary_large_image',
      title: SITE_TITLE,
      description: SITE_DESCRIPTION,
      images: ['/images/applh-studio-hero.jpg'],
    },
  };
}

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html
      lang="en"
      suppressHydrationWarning
      className={`${plusJakartaSans.variable} ${publicSans.variable} ${jetbrainsMono.variable} scroll-smooth`}
    >
      <body
        suppressHydrationWarning
        className="font-sans bg-slate-50 text-slate-900 antialiased selection:bg-blue-100 selection:text-blue-900"
      >
        {children}
      </body>
    </html>
  );
}
