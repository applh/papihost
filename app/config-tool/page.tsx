import type { Metadata } from 'next';
import ConfigImportExportTool from '@/components/papihost/ConfigImportExportTool';

export const metadata: Metadata = {
  title: 'PAPIHOST_CONFIG Import / Export Tool',
  description:
    'Browser-local tool to decode, edit, and re-encode PAPIHOST_CONFIG environment secrets without sending credentials to the server.',
  robots: {
    index: false,
    follow: false,
  },
};

export default function ConfigToolPage() {
  return <ConfigImportExportTool />;
}
