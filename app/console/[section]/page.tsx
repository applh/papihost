import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import {
  buildConsoleUrl,
  CONSOLE_SECTION_META,
  isNavSection,
  resolveConsoleAlias,
} from '@/lib/consoleRoutes';

interface ConsoleSectionPageProps {
  params: Promise<{ section: string }>;
}

export async function generateMetadata({ params }: ConsoleSectionPageProps): Promise<Metadata> {
  const { section } = await params;
  const normalized = section.trim().toLowerCase();

  if (isNavSection(normalized)) {
    return {
      title: CONSOLE_SECTION_META[normalized].title,
      robots: {
        index: false,
        follow: false,
      },
    };
  }

  const alias = resolveConsoleAlias(normalized);
  if (alias) {
    return {
      title: CONSOLE_SECTION_META[alias.section].title,
      robots: {
        index: false,
        follow: false,
      },
    };
  }

  return {
    title: 'Host Console',
    robots: {
      index: false,
      follow: false,
    },
  };
}

export default async function ConsoleSectionPage({ params }: ConsoleSectionPageProps) {
  const { section } = await params;
  const normalized = section.trim().toLowerCase();

  if (isNavSection(normalized)) {
    if (section !== normalized) {
      redirect(`/console/${normalized}`);
    }
    return null;
  }

  const alias = resolveConsoleAlias(normalized);
  if (alias) {
    redirect(buildConsoleUrl(alias.section, { tab: alias.tab }));
  }

  redirect('/console/overview');
}
