import type { Metadata } from 'next';
import ScalingDocsView from '@/components/scaling/ScalingDocsView';

export const metadata: Metadata = {
  title: 'Website & WebApp Scaling Use Cases (1 to 1,000+ Pages)',
  description:
    'Interactive architecture guide, PapiHost codebase capability review, and Manifest v1.0 blueprints for missing plugins scaling from 1 to 1,000+ pages.',
};

export default function ScalingDocsPage() {
  return <ScalingDocsView />;
}
