import type { Metadata } from 'next';
import { JetBrains_Mono, Plus_Jakarta_Sans, Public_Sans } from 'next/font/google';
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

export const metadata: Metadata = {
  title: 'PapiHost — PHP Shared Hosting Control Plane & MCP Server',
  description:
    'Manage PHP-based shared hosting securely via signed REST APIs, an installable php-src agent, and an MCP server for AI agents and Google AI Studio.',
  openGraph: {
    title: 'PapiHost — PHP Shared Hosting Control Plane & MCP Server',
    description:
      'Manage PHP-based shared hosting securely via signed REST APIs, an installable php-src agent, and an MCP server for AI agents and Google AI Studio.',
    type: 'website',
  },
  twitter: {
    card: 'summary_large_image',
    title: 'PapiHost — PHP Shared Hosting Control Plane & MCP Server',
    description:
      'Manage PHP-based shared hosting securely via signed REST APIs, an installable php-src agent, and an MCP server for AI agents and Google AI Studio.',
  },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html
      lang="en"
      className={`${plusJakartaSans.variable} ${publicSans.variable} ${jetbrainsMono.variable}`}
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
