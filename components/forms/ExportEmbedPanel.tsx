'use client';

import React, { useMemo, useState } from 'react';
import JSZip from 'jszip';
import {
  AlertCircle,
  Check,
  Copy,
  Download,
  FileArchive,
  FileJson,
  Sparkles,
} from 'lucide-react';
import {
  buildEmbedSnippet,
  buildMcpUpsertPayload,
  buildStarterIndexHtml,
  validateFormSpec,
  type DomainFormSpec,
} from '@/lib/formSchema';

interface ExportEmbedPanelProps {
  spec: DomainFormSpec;
  targetHost?: string;
  onImportSpec: (spec: DomainFormSpec) => void;
}

export default function ExportEmbedPanel({
  spec,
  targetHost,
  onImportSpec,
}: ExportEmbedPanelProps) {
  const [mcpHost, setMcpHost] = useState(targetHost || 'example.com');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [jsonDraft, setJsonDraft] = useState<string>(() => JSON.stringify(spec, null, 2));
  const [jsonDirty, setJsonDirty] = useState(false);
  const [importErrors, setImportErrors] = useState<string[]>([]);
  const [importSuccess, setImportSuccess] = useState(false);
  const [zipping, setZipping] = useState(false);

  const canonicalJson = useMemo(() => JSON.stringify(spec, null, 2), [spec]);
  const displayedJson = jsonDirty ? jsonDraft : canonicalJson;

  const embedSnippet = useMemo(() => buildEmbedSnippet(spec.id), [spec.id]);
  const mcpPayload = useMemo(
    () => JSON.stringify(buildMcpUpsertPayload(mcpHost, spec), null, 2),
    [mcpHost, spec]
  );

  async function copyText(key: string, text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey((curr) => (curr === key ? null : curr)), 1800);
    } catch {
      // Clipboard API unavailable in non-secure context
    }
  }

  function handleDownloadJson() {
    const blob = new Blob([canonicalJson + '\n'], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${spec.id || 'form'}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }

  async function handleDownloadStarterZip() {
    setZipping(true);
    try {
      const zip = new JSZip();
      zip.file('index.html', buildStarterIndexHtml(spec));
      zip.file(`.papihost/forms/${spec.id}.json`, canonicalJson + '\n');
      const blob = await zip.generateAsync({ type: 'blob' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${spec.id || 'form'}-site.zip`;
      a.click();
      URL.revokeObjectURL(url);
    } finally {
      setZipping(false);
    }
  }

  function handleApplyJson() {
    setImportSuccess(false);
    let parsed: unknown;
    try {
      parsed = JSON.parse(displayedJson);
    } catch (err) {
      setImportErrors([
        err instanceof Error ? `Invalid JSON syntax: ${err.message}` : 'Invalid JSON syntax.',
      ]);
      return;
    }

    const result = validateFormSpec(parsed);
    if (!result.ok || !result.normalized) {
      setImportErrors(result.errors);
      return;
    }

    setImportErrors([]);
    setJsonDirty(false);
    onImportSpec(result.normalized);
    setImportSuccess(true);
    setTimeout(() => setImportSuccess(false), 2200);
  }

  return (
    <div className="space-y-5">
      {/* Quick downloads */}
      <div className="p-4 bg-white border border-slate-200 rounded-xl space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-600">
              Package & Deployment Path
            </h3>
            <p className="text-xs text-slate-600 mt-1">
              Place this JSON at{' '}
              <code className="font-mono text-slate-900 bg-slate-100 px-1.5 py-0.5 rounded">
                .papihost/forms/{spec.id}.json
              </code>{' '}
              inside your ZIP archive or proxy origin.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleDownloadJson}
              className="h-9 px-3 bg-white hover:bg-slate-50 border border-slate-300 text-slate-800 text-xs font-medium rounded-lg inline-flex items-center gap-1.5"
            >
              <FileJson className="w-3.5 h-3.5 text-blue-600" />
              <span>Download {spec.id}.json</span>
            </button>
            <button
              type="button"
              onClick={handleDownloadStarterZip}
              disabled={zipping}
              className="h-9 px-3 bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-xs font-medium rounded-lg inline-flex items-center gap-1.5"
            >
              <FileArchive className="w-3.5 h-3.5" />
              <span>{zipping ? 'Building ZIP...' : 'Download Starter ZIP'}</span>
            </button>
          </div>
        </div>
      </div>

      {/* HTML Embed Snippet */}
      <div className="p-4 bg-white border border-slate-200 rounded-xl space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-600">
            HTML Embed Tag (ZIP / Proxy / Single HTML)
          </h3>
          <button
            type="button"
            onClick={() => copyText('embed', embedSnippet)}
            className="text-xs font-medium text-blue-600 hover:text-blue-700 inline-flex items-center gap-1 whitespace-nowrap shrink-0"
          >
            {copiedKey === 'embed' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
            <span>{copiedKey === 'embed' ? 'Copied' : 'Copy snippet'}</span>
          </button>
        </div>
        <pre className="p-3 bg-slate-950 text-slate-100 rounded-lg text-xs font-mono overflow-x-auto leading-relaxed">
          {embedSnippet}
        </pre>
      </div>

      {/* MCP Tool Payload */}
      <div className="p-4 bg-white border border-slate-200 rounded-xl space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <Sparkles className="w-3.5 h-3.5 text-blue-600" />
            <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-600">
              AI Agent / MCP Upsert Payload
            </h3>
          </div>
          <div className="flex items-center gap-2">
            <input
              type="text"
              aria-label="Target domain host for MCP payload"
              value={mcpHost}
              onChange={(e) => setMcpHost(e.target.value)}
              placeholder="example.com"
              className="h-8 w-40 px-2 text-xs font-mono bg-slate-50 border border-slate-300 rounded-md focus:outline-none focus:border-blue-600"
            />
            <button
              type="button"
              onClick={() => copyText('mcp', mcpPayload)}
              className="text-xs font-medium text-blue-600 hover:text-blue-700 inline-flex items-center gap-1 whitespace-nowrap shrink-0"
            >
              {copiedKey === 'mcp' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
              <span>{copiedKey === 'mcp' ? 'Copied' : 'Copy JSON-RPC'}</span>
            </button>
          </div>
        </div>
        <pre className="p-3 bg-slate-950 text-slate-100 rounded-lg text-[11px] font-mono overflow-x-auto max-h-56 leading-relaxed">
          {mcpPayload}
        </pre>
      </div>

      {/* Full JSON Editor & Importer */}
      <div className="p-4 bg-white border border-slate-200 rounded-xl space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-600">
            Full Form JSON (Import / Edit)
          </h3>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => copyText('json', canonicalJson)}
              className="h-8 px-2.5 text-xs font-medium text-slate-700 bg-white hover:bg-slate-50 border border-slate-300 rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              {copiedKey === 'json' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
              <span>{copiedKey === 'json' ? 'Copied' : 'Copy JSON'}</span>
            </button>
            {jsonDirty && (
              <button
                type="button"
                onClick={() => {
                  setJsonDirty(false);
                  setImportErrors([]);
                }}
                className="h-8 px-2.5 text-xs font-medium text-slate-600 hover:text-slate-900 whitespace-nowrap shrink-0"
              >
                Revert
              </button>
            )}
            <button
              type="button"
              onClick={handleApplyJson}
              className="h-8 px-3 bg-slate-900 hover:bg-slate-800 text-white text-xs font-medium rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Apply JSON</span>
            </button>
          </div>
        </div>

        <textarea
          aria-label="Form specification JSON"
          value={displayedJson}
          onChange={(e) => {
            setJsonDraft(e.target.value);
            setJsonDirty(true);
            setImportSuccess(false);
          }}
          rows={14}
          spellCheck={false}
          className="w-full p-3 text-xs font-mono bg-slate-50 border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:border-blue-600 leading-relaxed"
        />

        {importErrors.length > 0 && (
          <div
            role="alert"
            className="p-3 bg-rose-50 border border-rose-200 rounded-lg space-y-1 text-xs text-rose-800"
          >
            <div className="font-semibold flex items-center gap-1.5">
              <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
              <span>Schema validation failed ({importErrors.length})</span>
            </div>
            <ul className="list-disc pl-5 space-y-0.5">
              {importErrors.map((err, i) => (
                <li key={i}>{err}</li>
              ))}
            </ul>
          </div>
        )}

        {importSuccess && (
          <div role="status" className="text-xs font-medium text-emerald-700 flex items-center gap-1.5">
            <Check className="w-4 h-4 text-emerald-600" />
            <span>Valid v1.0 JSON applied to visual builder.</span>
          </div>
        )}
      </div>
    </div>
  );
}
