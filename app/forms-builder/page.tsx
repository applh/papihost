import Link from 'next/link';
import type { Metadata } from 'next';
import { ArrowLeft, Layers } from 'lucide-react';
import FormBuilderStudio from '@/components/forms/FormBuilderStudio';

export const metadata: Metadata = {
  title: 'PapiHost Form Builder — Visual JSON Form Studio',
  description:
    'Design standard v1.0 JSON form definitions with frontend fields, conditional visibility, and alias-based PHP backend pipelines for ZIP archives and proxy sites.',
};

export default function FormsBuilderPage() {
  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex flex-col">
      {/* Crisp 3-zone top bar */}
      <header className="h-14 border-b border-slate-200 bg-white sticky top-0 z-30">
        <div className="max-w-7xl mx-auto h-full px-4 sm:px-6 lg:px-8 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <Link
              href="/console"
              className="font-display text-base font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0 inline-flex items-center gap-2"
            >
              <Layers className="w-4 h-4 text-blue-600" />
              <span>PapiHost Form Builder</span>
            </Link>
            <span className="hidden md:inline text-slate-300" aria-hidden="true">
              /
            </span>
            <span className="hidden md:inline text-xs font-mono text-slate-500 truncate">
              .papihost/forms/&lt;id&gt;.json
            </span>
          </div>

          <nav className="flex items-center gap-2 shrink-0">
            <Link
              href="/console"
              className="h-9 px-3 bg-white hover:bg-slate-50 border border-slate-300 text-slate-700 text-xs font-medium rounded-lg transition-colors inline-flex items-center gap-1.5 whitespace-nowrap"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>Console</span>
            </Link>
          </nav>
        </div>
      </header>

      <main className="flex-1 w-full max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-3">
          <div>
            <h1 className="font-display text-2xl font-bold tracking-tight text-slate-900">
              Domain Form Studio
            </h1>
            <p className="text-sm text-slate-600 mt-1 max-w-2xl">
              Build standard v1.0 JSON form specs for ZIP archives, proxy source sites, and MCP
              agents. Test conditional fields and backend pipelines live before exporting.
            </p>
          </div>
          <div className="text-xs font-mono text-slate-500 shrink-0">
            Runtime: &lt;papihost-form&gt; + /_forms/runtime.js
          </div>
        </div>

        <FormBuilderStudio />
      </main>
    </div>
  );
}
