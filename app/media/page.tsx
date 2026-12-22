import type { Metadata } from 'next';
import Link from 'next/link';
import PublishedMediaPlayer from '@/components/media/PublishedMediaPlayer';

export const metadata: Metadata = {
  title: 'Multimedia Player',
  description:
    'Upload, inspect, and play images, videos, audio tracks, and PDF documents from member workspaces or local ZIP archives.',
};

export default function MediaPlayerPage() {
  const currentYear = new Date().getUTCFullYear();

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex flex-col">
      {/* Strict 3-Zone Top Bar Contract */}
      <header className="sticky top-0 z-30 h-16 bg-white/95 backdrop-blur border-b border-slate-200">
        <div className="max-w-6xl mx-auto h-full px-5 sm:px-6 lg:px-8 flex items-center justify-between gap-8">
          <Link
            href="/"
            className="font-display text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0"
          >
            applh.com
          </Link>

          <nav
            aria-label="Primary navigation"
            className="hidden md:flex items-center gap-7 text-sm font-medium text-slate-600"
          >
            <Link
              href="/"
              className="hover:text-slate-950 hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0"
            >
              Studio
            </Link>
            <Link
              href="/media"
              aria-current="page"
              className="text-slate-950 font-semibold underline underline-offset-4 whitespace-nowrap shrink-0"
            >
              Media Player
            </Link>
            <Link
              href="/console"
              className="hover:text-slate-950 hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0"
            >
              Host Console
            </Link>
            <Link
              href="/config-tool"
              className="hover:text-slate-950 hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0"
            >
              Config Tool
            </Link>
          </nav>

          <div className="flex items-center shrink-0">
            <Link
              href="/console"
              className="h-10 px-4 bg-blue-700 hover:bg-blue-800 text-white text-xs sm:text-sm font-medium rounded-lg transition-colors inline-flex items-center justify-center whitespace-nowrap shrink-0"
            >
              Open Console
            </Link>
          </div>
        </div>
      </header>

      <main className="flex-1 w-full max-w-6xl mx-auto px-5 sm:px-6 lg:px-8 py-8">
        <PublishedMediaPlayer />
      </main>

      <footer className="border-t border-slate-200 bg-white py-8">
        <div className="max-w-6xl mx-auto px-5 sm:px-6 lg:px-8 flex flex-col sm:flex-row sm:items-center justify-between gap-4 text-xs text-slate-500">
          <div className="flex items-center gap-2">
            <span className="font-display font-bold text-slate-900">applh.com</span>
            <span aria-hidden="true">·</span>
            <span>Workspace Multimedia Player</span>
            <span aria-hidden="true">·</span>
            <span>&copy; {currentYear}</span>
          </div>
          <nav aria-label="Footer navigation" className="flex items-center gap-5">
            <Link href="/" className="hover:text-slate-900 hover:underline underline-offset-4">
              Studio Home
            </Link>
            <Link href="/console" className="hover:text-slate-900 hover:underline underline-offset-4">
              Host Console
            </Link>
          </nav>
        </div>
      </footer>
    </div>
  );
}
