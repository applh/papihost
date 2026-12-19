import type { Metadata } from 'next';
import PapiHostApp from '@/components/papihost/PapiHostApp';

export const metadata: Metadata = {
  title: 'Host Console',
  description:
    'Manage PHP shared hosting endpoints, php-src agent bundles, and MCP integrations for applh.com.',
  robots: {
    index: false,
    follow: false,
  },
};

export default function ConsolePage() {
  return <PapiHostApp />;
}
