import React, { Suspense } from 'react';
import type { Metadata } from 'next';
import PapiHostApp from '@/components/papihost/PapiHostApp';

export const metadata: Metadata = {
  title: {
    default: 'Host Console',
    template: '%s · PapiHost Console',
  },
  description:
    'Manage PHP shared hosting endpoints, php-src agent bundles, and MCP integrations for applh.com.',
  robots: {
    index: false,
    follow: false,
  },
};

export default function ConsoleLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <Suspense
        fallback={
          <div className="min-h-screen bg-slate-50 flex items-center justify-center">
            <div className="text-sm text-slate-500">Loading PapiHost console...</div>
          </div>
        }
      >
        <PapiHostApp />
      </Suspense>
      {children}
    </>
  );
}
