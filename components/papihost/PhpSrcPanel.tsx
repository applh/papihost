'use client';

import React, { useState } from 'react';
import { Check, Copy, Download, FileCode2, KeyRound, ShieldCheck } from 'lucide-react';
import CompactConfigBuilder from './CompactConfigBuilder';
import type { PhpSrcFile } from './types';
import { formatBytes, generateRandomHex } from './types';

interface PhpSrcPanelProps {
  token: string;
  files: PhpSrcFile[];
  totalBytes: number;
}

export default function PhpSrcPanel({ token, files, totalBytes }: PhpSrcPanelProps) {
  const defaultPath =
    files.find((f) => f.path === 'public/index.php')?.path || files[0]?.path || 'public/index.php';
  const [selectedPath, setSelectedPath] = useState<string>(defaultPath);
  const [copiedFile, setCopiedFile] = useState(false);

  // Ready-to-upload config/config.php generator (client-side random credentials)
  const [includeConfig, setIncludeConfig] = useState(true);
  const [genApiKey, setGenApiKey] = useState(() => `pk_${generateRandomHex(12)}`);
  const [genHmacSecret, setGenHmacSecret] = useState(() => generateRandomHex(32));
  const [genMcpToken, setGenMcpToken] = useState(() => `ph_mcp_${generateRandomHex(20)}`);
  const [siteRootMode, setSiteRootMode] = useState<'self_site' | 'public_html' | 'parent'>(
    'self_site'
  );
  const [readOnly, setReadOnly] = useState(false);
  const [allowDbWrites, setAllowDbWrites] = useState(false);
  const [seoIndexing, setSeoIndexing] = useState(false);
  const [contactFrom, setContactFrom] = useState('contact@applh.com');
  const [contactTo, setContactTo] = useState('contact@applh.com');
  const [mailRateLimit, setMailRateLimit] = useState('30');
  const [mailAllowedDomains, setMailAllowedDomains] = useState('');
  const [workspaceQuotaMb, setWorkspaceQuotaMb] = useState('25');
  const [downloading, setDownloading] = useState(false);
  const [copiedCreds, setCopiedCreds] = useState(false);
  const [downloadError, setDownloadError] = useState<string | null>(null);

  const selectedFile = files.find((f) => f.path === selectedPath) || files[0] || null;
  const publicFiles = files.filter(
    (f) => f.exposure === 'public' || f.path.startsWith('public/')
  );
  const privateFiles = files.filter(
    (f) => f.exposure !== 'public' && !f.path.startsWith('public/')
  );

  function regenerateCredentials() {
    setGenApiKey(`pk_${generateRandomHex(12)}`);
    setGenHmacSecret(generateRandomHex(32));
    setGenMcpToken(`ph_mcp_${generateRandomHex(20)}`);
  }

  async function handleCopyFile() {
    if (!selectedFile) return;
    await navigator.clipboard.writeText(selectedFile.content);
    setCopiedFile(true);
    setTimeout(() => setCopiedFile(false), 1800);
  }

  async function handleCopyCreds() {
    await navigator.clipboard.writeText(
      `API Key: ${genApiKey}\nHMAC Secret: ${genHmacSecret}\nDirect PHP MCP Bearer Token: ${genMcpToken}`
    );
    setCopiedCreds(true);
    setTimeout(() => setCopiedCreds(false), 1800);
  }

  async function handleDownloadZip() {
    setDownloading(true);
    setDownloadError(null);
    try {
      const payload = includeConfig
        ? {
            apiKey: genApiKey,
            hmacSecret: genHmacSecret,
            mcpToken: genMcpToken,
            siteRoot: siteRootMode,
            readOnly,
            allowDbWrites,
            seoIndexing,
            contactFrom: contactFrom.trim() || 'contact@applh.com',
            contactTo: contactTo.trim() || 'contact@applh.com',
            mailRateLimitPerHour: Math.max(1, Math.min(500, Number(mailRateLimit) || 30)),
            mailAllowedDomains: mailAllowedDomains
              .split(',')
              .map((d) => d.trim())
              .filter(Boolean),
            workspaceQuotaMb: Math.max(1, Math.min(250, Number(workspaceQuotaMb) || 25)),
          }
        : undefined;

      const res = await fetch('/api/php-src/download', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: payload ? JSON.stringify(payload) : '',
      });

      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setDownloadError(data.error || 'Failed to build ZIP bundle.');
        return;
      }

      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = 'papihost-php-src.zip';
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);
    } catch {
      setDownloadError('Network error while generating ZIP archive.');
    } finally {
      setDownloading(false);
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-xl font-bold text-slate-900">
            PHP Shared Hosting Agent (<span className="font-mono">php-src</span>)
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            Zero-dependency PHP 8.1+ source bundle ({files.length} files · {formatBytes(totalBytes)}) with{' '}
            <span className="font-mono text-xs text-slate-800">public/</span> isolated as DocumentRoot.
          </p>
        </div>
        <button
          type="button"
          disabled={downloading}
          onClick={() => void handleDownloadZip()}
          className="h-10 px-4 bg-blue-600 hover:bg-blue-700 disabled:bg-blue-400 text-white text-sm font-medium rounded-lg transition-colors inline-flex items-center gap-2 whitespace-nowrap shrink-0 self-start"
        >
          <Download className="w-4 h-4" />
          <span>{downloading ? 'Building ZIP...' : 'Download php-src.zip'}</span>
        </button>
      </div>

      {/* Deployment Config Generator */}
      <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-slate-200">
          <div className="flex items-center gap-2">
            <KeyRound className="w-4 h-4 text-blue-600" />
            <h2 className="font-display text-sm font-semibold text-slate-900">
              Pre-configured Installer Bundle Options
            </h2>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={regenerateCredentials}
              className="h-8 px-3 bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-medium rounded-md whitespace-nowrap"
            >
              Regenerate Keys
            </button>
            <button
              type="button"
              onClick={() => void handleCopyCreds()}
              className="h-8 px-3 bg-white hover:bg-slate-50 border border-slate-300 text-slate-700 text-xs font-medium rounded-md inline-flex items-center gap-1.5 whitespace-nowrap"
            >
              {copiedCreds ? <Check className="w-3.5 h-3.5 text-green-700" /> : <Copy className="w-3.5 h-3.5" />}
              <span>{copiedCreds ? 'Copied' : 'Copy Credentials'}</span>
            </button>
          </div>
        </div>

        <label className="inline-flex items-center gap-2.5 text-sm text-slate-800 cursor-pointer">
          <input
            type="checkbox"
            checked={includeConfig}
            onChange={(e) => setIncludeConfig(e.target.checked)}
            className="w-4 h-4 rounded border-slate-300 text-blue-600"
          />
          <span>
            Include a generated <span className="font-mono text-xs">config/config.php</span>{' '}
            (outside <span className="font-mono text-xs">public/</span>) inside the downloaded ZIP
          </span>
        </label>

        {includeConfig && (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label htmlFor="php-src-api-key" className="block text-xs font-medium text-slate-700 mb-1">
                API Key
              </label>
              <input
                id="php-src-api-key"
                type="text"
                value={genApiKey}
                onChange={(e) => setGenApiKey(e.target.value)}
                className="w-full h-9 px-3 font-mono text-xs bg-slate-50 border border-slate-300 rounded-lg"
              />
            </div>
            <div>
              <label htmlFor="php-src-hmac-secret" className="block text-xs font-medium text-slate-700 mb-1">
                HMAC-SHA256 Secret
              </label>
              <input
                id="php-src-hmac-secret"
                type="text"
                value={genHmacSecret}
                onChange={(e) => setGenHmacSecret(e.target.value)}
                className="w-full h-9 px-3 font-mono text-xs bg-slate-50 border border-slate-300 rounded-lg"
              />
            </div>
            <div className="md:col-span-2">
              <label htmlFor="php-src-mcp-token" className="block text-xs font-medium text-slate-700 mb-1">
                Direct PHP MCP Bearer Token (<span className="font-mono">mcp.token</span> for <span className="font-mono">/mcp</span>)
              </label>
              <input
                id="php-src-mcp-token"
                type="text"
                value={genMcpToken}
                onChange={(e) => setGenMcpToken(e.target.value)}
                className="w-full h-9 px-3 font-mono text-xs bg-slate-50 border border-slate-300 rounded-lg"
              />
            </div>
            <div>
              <label htmlFor="php-src-site-root" className="block text-xs font-medium text-slate-700 mb-1">
                Managed Site Root (<span className="font-mono">site_root</span>)
              </label>
              <select
                id="php-src-site-root"
                value={siteRootMode}
                onChange={(e) =>
                  setSiteRootMode(e.target.value as 'self_site' | 'public_html' | 'parent')
                }
                className="w-full h-9 px-3 text-xs bg-white border border-slate-300 rounded-lg"
              >
                <option value="self_site">Isolated site directory ($baseDir . &apos;/site&apos;)</option>
                <option value="public_html">Sibling public_html (dirname($baseDir) . &apos;/public_html&apos;)</option>
                <option value="parent">Parent hosting directory (dirname($baseDir))</option>
              </select>
            </div>
            <div>
              <label htmlFor="php-src-contact-from" className="block text-xs font-medium text-slate-700 mb-1">
                Contact From Email (<span className="font-mono">contact.from</span>)
              </label>
              <input
                id="php-src-contact-from"
                type="email"
                value={contactFrom}
                onChange={(e) => setContactFrom(e.target.value)}
                placeholder="contact@applh.com"
                className="w-full h-9 px-3 font-mono text-xs bg-white border border-slate-300 rounded-lg"
              />
            </div>
            <div>
              <label htmlFor="php-src-contact-to" className="block text-xs font-medium text-slate-700 mb-1">
                Contact To Email (<span className="font-mono">contact.to</span>)
              </label>
              <input
                id="php-src-contact-to"
                type="email"
                value={contactTo}
                onChange={(e) => setContactTo(e.target.value)}
                placeholder="contact@applh.com"
                className="w-full h-9 px-3 font-mono text-xs bg-white border border-slate-300 rounded-lg"
              />
            </div>
            <div>
              <label htmlFor="php-src-mail-domains" className="block text-xs font-medium text-slate-700 mb-1">
                Mail Allowed Domains (<span className="font-mono">mail.allowed_domains</span>)
              </label>
              <input
                id="php-src-mail-domains"
                type="text"
                value={mailAllowedDomains}
                onChange={(e) => setMailAllowedDomains(e.target.value)}
                placeholder="Optional: applh.com, example.org"
                className="w-full h-9 px-3 font-mono text-xs bg-white border border-slate-300 rounded-lg"
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label htmlFor="php-src-mail-limit" className="block text-xs font-medium text-slate-700 mb-1">
                  Mail Limit / Hour
                </label>
                <input
                  id="php-src-mail-limit"
                  type="number"
                  min={1}
                  max={500}
                  value={mailRateLimit}
                  onChange={(e) => setMailRateLimit(e.target.value)}
                  className="w-full h-9 px-3 font-mono tabular-nums text-xs bg-white border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label htmlFor="php-src-ws-quota" className="block text-xs font-medium text-slate-700 mb-1">
                  Member Quota (MB)
                </label>
                <input
                  id="php-src-ws-quota"
                  type="number"
                  min={1}
                  max={250}
                  value={workspaceQuotaMb}
                  onChange={(e) => setWorkspaceQuotaMb(e.target.value)}
                  className="w-full h-9 px-3 font-mono tabular-nums text-xs bg-white border border-slate-300 rounded-lg"
                />
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-5 pt-2 md:col-span-2">
              <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={readOnly}
                  onChange={(e) => setReadOnly(e.target.checked)}
                  className="w-4 h-4 rounded border-slate-300 text-blue-600"
                />
                <span>Start in read_only mode</span>
              </label>
              <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={allowDbWrites}
                  onChange={(e) => setAllowDbWrites(e.target.checked)}
                  className="w-4 h-4 rounded border-slate-300 text-blue-600"
                />
                <span>Allow SQLite/MySQL write queries</span>
              </label>
              <div className="inline-flex items-center gap-2.5 text-xs text-slate-700">
                <button
                  type="button"
                  role="switch"
                  aria-checked={seoIndexing}
                  aria-label="Activate SEO referencing to bots in config.php"
                  onClick={() => setSeoIndexing((prev) => !prev)}
                  className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors ${
                    seoIndexing ? 'bg-blue-600' : 'bg-slate-300'
                  }`}
                >
                  <span
                    className={`inline-block h-3.5 w-3.5 rounded-full bg-white transition-transform ${
                      seoIndexing ? 'translate-x-4.5' : 'translate-x-0.5'
                    }`}
                  />
                </button>
                <span>
                  Activate SEO bot referencing (<span className="font-mono">seo.allow_bots</span> · default OFF)
                </span>
              </div>
            </div>
          </div>
        )}

        {downloadError && (
          <div className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2.5">
            {downloadError}
          </div>
        )}
      </section>

      {/* Single-Secret Google AI Studio Builder */}
      <CompactConfigBuilder
        apiKey={genApiKey}
        hmacSecret={genHmacSecret}
        mcpToken={genMcpToken}
        onMcpTokenChange={setGenMcpToken}
        readOnly={readOnly}
      />

      {/* Source Explorer */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <section className="lg:col-span-4 bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-4 py-3.5 border-b border-slate-200 flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-900">Repository Folder: /php-src</span>
            <span className="text-xs font-mono tabular-nums text-slate-500">{files.length} files</span>
          </div>

          {/* Public DocumentRoot group */}
          <div className="px-4 py-2 bg-slate-50 border-b border-slate-200 flex items-center justify-between">
            <span className="text-xs font-semibold text-blue-700">
              Document Root (public/)
            </span>
            <span className="text-xs font-mono tabular-nums text-slate-500">
              {publicFiles.length} web files
            </span>
          </div>
          <div className="divide-y divide-slate-100">
            {publicFiles.map((file) => (
              <button
                key={file.path}
                type="button"
                onClick={() => setSelectedPath(file.path)}
                className={`w-full px-4 py-2.5 text-left flex items-center justify-between gap-2 text-xs transition-colors ${
                  selectedFile?.path === file.path
                    ? 'bg-blue-50 text-blue-900 font-medium'
                    : 'text-slate-700 hover:bg-slate-50'
                }`}
              >
                <span className="inline-flex items-center gap-2 min-w-0">
                  <FileCode2 className="w-3.5 h-3.5 shrink-0 text-blue-500" />
                  <span className="font-mono truncate">{file.path}</span>
                </span>
                <span className="font-mono tabular-nums text-slate-400 shrink-0">
                  {formatBytes(file.size)}
                </span>
              </button>
            ))}
          </div>

          {/* Private / Confidential group */}
          <div className="px-4 py-2 bg-slate-50 border-y border-slate-200 flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-700">
              Private (Outside public/)
            </span>
            <span className="text-xs font-mono tabular-nums text-slate-500">
              {privateFiles.length} files
            </span>
          </div>
          <div className="divide-y divide-slate-100">
            {privateFiles.map((file) => (
              <button
                key={file.path}
                type="button"
                onClick={() => setSelectedPath(file.path)}
                className={`w-full px-4 py-2.5 text-left flex items-center justify-between gap-2 text-xs transition-colors ${
                  selectedFile?.path === file.path
                    ? 'bg-blue-50 text-blue-900 font-medium'
                    : 'text-slate-700 hover:bg-slate-50'
                }`}
              >
                <span className="inline-flex items-center gap-2 min-w-0">
                  <FileCode2 className="w-3.5 h-3.5 shrink-0 text-slate-400" />
                  <span className="font-mono truncate">{file.path}</span>
                </span>
                <span className="font-mono tabular-nums text-slate-400 shrink-0">
                  {formatBytes(file.size)}
                </span>
              </button>
            ))}
          </div>

          <div className="p-4 border-t border-slate-200 bg-slate-50/70 space-y-2 text-xs text-slate-600">
            <div className="flex items-center gap-1.5 font-medium text-slate-800">
              <ShieldCheck className="w-3.5 h-3.5 text-green-700" />
              <span>DocumentRoot Isolation</span>
            </div>
            <p className="leading-relaxed">
              Point your web server&apos;s DocumentRoot strictly to{' '}
              <span className="font-mono">public/</span>, which contains only{' '}
              <span className="font-mono">index.php</span> and a minimal{' '}
              <span className="font-mono">.htaccess</span> front-controller rewrite. All logic and
              confidential files (<span className="font-mono">config/config.php</span>,{' '}
              <span className="font-mono">src/</span>, <span className="font-mono">bin/</span>,{' '}
              <span className="font-mono">bootstrap.php</span>, and{' '}
              <span className="font-mono">storage/</span>) stay outside the web root.
            </p>
          </div>
        </section>

        <section className="lg:col-span-8 bg-white border border-slate-200 rounded-xl overflow-hidden">
          {selectedFile ? (
            <>
              <div className="px-5 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-xs font-medium text-slate-900">
                      php-src/{selectedFile.path}
                    </span>
                    <span
                      className={`text-[11px] font-medium ${
                        selectedFile.path.startsWith('public/')
                          ? 'text-blue-700'
                          : 'text-slate-500'
                      }`}
                    >
                      {selectedFile.path.startsWith('public/')
                        ? '· Public DocumentRoot'
                        : '· Private (Outside public/)'}
                    </span>
                  </div>
                  <div className="font-mono text-[11px] text-slate-400 mt-0.5 truncate">
                    SHA-256: {selectedFile.sha256.slice(0, 24)}… · {formatBytes(selectedFile.size)}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => void handleCopyFile()}
                  className="h-8 px-3 bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-medium rounded-md inline-flex items-center gap-1.5 whitespace-nowrap"
                >
                  {copiedFile ? (
                    <Check className="w-3.5 h-3.5 text-green-700" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" />
                  )}
                  <span>{copiedFile ? 'Copied' : 'Copy Source'}</span>
                </button>
              </div>
              <pre className="p-5 bg-slate-950 text-slate-100 font-mono text-xs leading-relaxed overflow-auto max-h-[600px]">
                <code>{selectedFile.content}</code>
              </pre>
            </>
          ) : (
            <div className="p-10 text-center text-xs text-slate-500">
              No files found in <span className="font-mono">php-src/</span>.
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
