'use client';

import React, { useMemo, useState } from 'react';
import Link from 'next/link';
import {
  AlertTriangle,
  ArrowLeft,
  Check,
  Copy,
  Eye,
  EyeOff,
  FileCode2,
  KeyRound,
  Plus,
  RefreshCw,
  Server,
  ShieldCheck,
  Trash2,
  Upload,
} from 'lucide-react';
import {
  buildCompactConfigPayload,
  decodeCompactConfigToken,
  encodeCompactConfigToken,
  generateRandomHex,
  type EditableCompactConfig,
  type EditableCompactHost,
} from './types';

function createEmptyHost(): EditableCompactHost {
  return {
    id: '',
    name: '',
    url: '',
    key: '',
    secret: '',
    env: 'production',
    provider: '',
    ro: false,
  };
}

function createEmptyConfig(): EditableCompactConfig {
  return {
    admin: '',
    mcp: '',
    key: '',
    hosts: [],
  };
}

function validateEditableConfig(config: EditableCompactConfig): string[] {
  const warnings: string[] = [];

  if (config.key.trim().length > 0 && config.key.trim().length < 16) {
    warnings.push('Explicit encryption key must be at least 16 characters (or leave blank to auto-derive).');
  }

  config.hosts.forEach((h, idx) => {
    const hasAnyField = Boolean(h.url.trim() || h.key.trim() || h.secret.trim() || h.name.trim());
    if (!hasAnyField) return;
    const label = h.name.trim() || `Host #${idx + 1}`;
    try {
      const parsed = new URL(h.url.trim());
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        warnings.push(`${label}: Endpoint URL must start with https:// or http://.`);
      }
    } catch {
      warnings.push(`${label}: Endpoint URL must be a valid URL (e.g. https://example.com/api.php).`);
    }
    if (h.key.trim().length < 4) {
      warnings.push(`${label}: API key must be at least 4 characters.`);
    }
    if (h.secret.trim().length < 8) {
      warnings.push(`${label}: HMAC secret must be at least 8 characters.`);
    }
  });

  return warnings;
}

export default function ConfigImportExportTool() {
  const [importInput, setImportInput] = useState('');
  const [importError, setImportError] = useState<string | null>(null);
  const [importNotice, setImportNotice] = useState<string | null>(null);

  const [config, setConfig] = useState<EditableCompactConfig>(() => createEmptyConfig());
  const [revealedFields, setRevealedFields] = useState<Record<string, boolean>>({});
  const [revealAll, setRevealAll] = useState(false);

  const [exportFormat, setExportFormat] = useState<'token' | 'json'>('token');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const validationWarnings = useMemo(() => validateEditableConfig(config), [config]);

  const payload = useMemo(() => buildCompactConfigPayload(config), [config]);
  const hasPayloadContent = Object.keys(payload).length > 0;

  const exportedValue = useMemo(() => {
    if (!hasPayloadContent) return '';
    if (exportFormat === 'json') {
      return JSON.stringify(payload, null, 2);
    }
    return encodeCompactConfigToken(payload);
  }, [payload, hasPayloadContent, exportFormat]);

  function isFieldVisible(fieldKey: string): boolean {
    return revealAll || Boolean(revealedFields[fieldKey]);
  }

  function toggleFieldVisibility(fieldKey: string) {
    setRevealedFields((prev) => ({ ...prev, [fieldKey]: !prev[fieldKey] }));
  }

  function handleImport() {
    setImportError(null);
    setImportNotice(null);
    const result = decodeCompactConfigToken(importInput);
    if (!result.ok || !result.config) {
      setImportError(result.error || 'Could not decode PAPIHOST_CONFIG value.');
      return;
    }
    setConfig(result.config);
    const hostCount = result.config.hosts.length;
    setImportNotice(
      `Imported from ${result.format === 'phcfg' ? 'phcfg_ token' : result.format === 'json' ? 'JSON' : 'base64'} · ${hostCount} host${hostCount === 1 ? '' : 's'} loaded.`
    );
  }

  function handleStartFresh() {
    setImportError(null);
    setImportNotice('Generated a fresh admin passcode and MCP bearer token in browser memory.');
    setConfig({
      admin: `ph_adm_${generateRandomHex(10)}`,
      mcp: `ph_mcp_${generateRandomHex(18)}`,
      key: '',
      hosts: [createEmptyHost()],
    });
  }

  function handleClearAll() {
    setImportInput('');
    setImportError(null);
    setImportNotice(null);
    setConfig(createEmptyConfig());
    setRevealedFields({});
    setRevealAll(false);
  }

  function updateHost(index: number, patch: Partial<EditableCompactHost>) {
    setConfig((prev) => ({
      ...prev,
      hosts: prev.hosts.map((host, idx) => (idx === index ? { ...host, ...patch } : host)),
    }));
  }

  function addHost() {
    setConfig((prev) => ({
      ...prev,
      hosts: [...prev.hosts, createEmptyHost()],
    }));
  }

  function removeHost(index: number) {
    setConfig((prev) => ({
      ...prev,
      hosts: prev.hosts.filter((_, idx) => idx !== index),
    }));
  }

  async function copyToClipboard(key: string, value: string) {
    if (!value) return;
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(null), 1800);
    } catch {
      // Clipboard API unavailable
    }
  }

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col text-slate-900">
      <header className="h-14 border-b border-slate-200 bg-white px-6 flex items-center justify-between gap-6">
        <div className="flex items-center gap-4 min-w-0">
          <Link
            href="/console"
            className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 hover:text-slate-900 whitespace-nowrap"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>Back to Console</span>
          </Link>
          <span className="text-slate-300" aria-hidden="true">
            |
          </span>
          <span className="font-display text-base font-bold tracking-tight text-slate-900 truncate">
            PAPIHOST_CONFIG Import / Export Tool
          </span>
        </div>

        <div className="flex items-center gap-2 text-xs text-emerald-700 whitespace-nowrap shrink-0">
          <ShieldCheck className="w-4 h-4" />
          <span className="hidden sm:inline">100% Browser-Local · Never Sent to Server</span>
          <span className="sm:hidden">Browser-Local</span>
        </div>
      </header>

      <main className="flex-1 w-full max-w-5xl mx-auto px-6 py-8 space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
          <div>
            <h1 className="font-display text-2xl font-bold tracking-tight text-slate-900">
              Decode, Edit &amp; Export <code className="font-mono text-xl">PAPIHOST_CONFIG</code>
            </h1>
            <p className="mt-1.5 text-sm text-slate-600 max-w-2xl leading-relaxed">
              Paste your existing <code className="font-mono text-xs text-slate-800">phcfg_...</code>{' '}
              or JSON environment secret to read or rotate the admin passcode, MCP token, and host
              entries, then copy the updated value back into your hosting secrets.
            </p>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={handleStartFresh}
              className="h-9 px-3 bg-white hover:bg-slate-100 border border-slate-300 text-slate-800 text-xs font-medium rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>Generate New</span>
            </button>
            <button
              type="button"
              onClick={handleClearAll}
              className="h-9 px-3 bg-white hover:bg-red-50 border border-slate-300 hover:border-red-200 text-slate-700 hover:text-red-700 text-xs font-medium rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>Clear All</span>
            </button>
          </div>
        </div>

        {/* Step 1: Import */}
        <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
          <div className="flex items-center justify-between gap-3 pb-3 border-b border-slate-200">
            <div className="flex items-center gap-2">
              <Upload className="w-4 h-4 text-blue-600" />
              <h2 className="font-display text-sm font-semibold text-slate-900">
                1. Import Existing Value
              </h2>
            </div>
            <span className="text-xs text-slate-500">
              Accepts <code className="font-mono">phcfg_...</code>, base64, or raw JSON
            </span>
          </div>

          <div>
            <label htmlFor="papihost-import-input" className="sr-only">
              Paste PAPIHOST_CONFIG value
            </label>
            <textarea
              id="papihost-import-input"
              rows={3}
              value={importInput}
              onChange={(e) => setImportInput(e.target.value)}
              placeholder='Paste your current PAPIHOST_CONFIG value here (e.g. phcfg_eyJhZG1pbiI6... or {"admin":"...","hosts":[...]})'
              spellCheck={false}
              className="w-full p-3 font-mono text-xs bg-slate-50 border border-slate-300 rounded-lg text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="text-xs text-slate-500">
              Runs purely in browser memory. This tool never reads or modifies the live server
              environment automatically.
            </div>
            <button
              type="button"
              onClick={handleImport}
              className="h-9 px-4 bg-blue-600 hover:bg-blue-700 text-white text-xs font-medium rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap"
            >
              <FileCode2 className="w-3.5 h-3.5" />
              <span>Decode &amp; Load</span>
            </button>
          </div>

          {importError && (
            <div
              role="alert"
              className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-3.5 py-2.5"
            >
              {importError}
            </div>
          )}

          {importNotice && (
            <div className="text-xs text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg px-3.5 py-2.5">
              {importNotice}
            </div>
          )}
        </section>

        {/* Step 2: Inspect & Edit */}
        <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-200">
            <div className="flex items-center gap-2">
              <KeyRound className="w-4 h-4 text-blue-600" />
              <h2 className="font-display text-sm font-semibold text-slate-900">
                2. Inspect &amp; Edit Credentials
              </h2>
            </div>

            <button
              type="button"
              onClick={() => setRevealAll((prev) => !prev)}
              className="h-8 px-3 bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-medium rounded-md inline-flex items-center gap-1.5 whitespace-nowrap"
            >
              {revealAll ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
              <span>{revealAll ? 'Hide All Secrets' : 'Reveal All Secrets'}</span>
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {/* Admin Passcode */}
            <div>
              <div className="flex items-center justify-between mb-1">
                <label htmlFor="cfg-admin" className="text-xs font-medium text-slate-700">
                  Admin Passcode (<code className="font-mono">admin</code>)
                </label>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      setConfig((prev) => ({
                        ...prev,
                        admin: `ph_adm_${generateRandomHex(10)}`,
                      }))
                    }
                    className="text-[11px] font-medium text-blue-600 hover:text-blue-700"
                  >
                    Rotate
                  </button>
                  <button
                    type="button"
                    onClick={() => void copyToClipboard('admin', config.admin)}
                    disabled={!config.admin}
                    className="text-[11px] font-medium text-slate-600 hover:text-slate-900 disabled:text-slate-300"
                  >
                    {copiedKey === 'admin' ? 'Copied' : 'Copy'}
                  </button>
                </div>
              </div>
              <div className="relative">
                <input
                  id="cfg-admin"
                  type={isFieldVisible('admin') ? 'text' : 'password'}
                  value={config.admin}
                  onChange={(e) => setConfig((prev) => ({ ...prev, admin: e.target.value }))}
                  placeholder="ph_adm_..."
                  autoComplete="off"
                  spellCheck={false}
                  className="w-full h-9 pl-3 pr-9 font-mono text-xs bg-slate-50 border border-slate-300 rounded-lg focus:outline-none focus:border-blue-600"
                />
                <button
                  type="button"
                  onClick={() => toggleFieldVisibility('admin')}
                  aria-label={isFieldVisible('admin') ? 'Hide admin passcode' : 'Show admin passcode'}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-500 hover:text-slate-800"
                >
                  {isFieldVisible('admin') ? (
                    <EyeOff className="w-3.5 h-3.5" />
                  ) : (
                    <Eye className="w-3.5 h-3.5" />
                  )}
                </button>
              </div>
            </div>

            {/* MCP Token */}
            <div>
              <div className="flex items-center justify-between mb-1">
                <label htmlFor="cfg-mcp" className="text-xs font-medium text-slate-700">
                  MCP Bearer Token (<code className="font-mono">mcp</code>)
                </label>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      setConfig((prev) => ({
                        ...prev,
                        mcp: `ph_mcp_${generateRandomHex(18)}`,
                      }))
                    }
                    className="text-[11px] font-medium text-blue-600 hover:text-blue-700"
                  >
                    Rotate
                  </button>
                  <button
                    type="button"
                    onClick={() => void copyToClipboard('mcp', config.mcp)}
                    disabled={!config.mcp}
                    className="text-[11px] font-medium text-slate-600 hover:text-slate-900 disabled:text-slate-300"
                  >
                    {copiedKey === 'mcp' ? 'Copied' : 'Copy'}
                  </button>
                </div>
              </div>
              <div className="relative">
                <input
                  id="cfg-mcp"
                  type={isFieldVisible('mcp') ? 'text' : 'password'}
                  value={config.mcp}
                  onChange={(e) => setConfig((prev) => ({ ...prev, mcp: e.target.value }))}
                  placeholder="ph_mcp_..."
                  autoComplete="off"
                  spellCheck={false}
                  className="w-full h-9 pl-3 pr-9 font-mono text-xs bg-slate-50 border border-slate-300 rounded-lg focus:outline-none focus:border-blue-600"
                />
                <button
                  type="button"
                  onClick={() => toggleFieldVisibility('mcp')}
                  aria-label={isFieldVisible('mcp') ? 'Hide MCP token' : 'Show MCP token'}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-500 hover:text-slate-800"
                >
                  {isFieldVisible('mcp') ? (
                    <EyeOff className="w-3.5 h-3.5" />
                  ) : (
                    <Eye className="w-3.5 h-3.5" />
                  )}
                </button>
              </div>
            </div>

            {/* Optional Encryption Key */}
            <div className="md:col-span-2">
              <div className="flex items-center justify-between mb-1">
                <label htmlFor="cfg-key" className="text-xs font-medium text-slate-700">
                  Explicit Encryption Key (<code className="font-mono">key</code>, optional)
                </label>
                <button
                  type="button"
                  onClick={() =>
                    setConfig((prev) => ({
                      ...prev,
                      key: generateRandomHex(24),
                    }))
                  }
                  className="text-[11px] font-medium text-blue-600 hover:text-blue-700"
                >
                  Generate 48-char Key
                </button>
              </div>
              <div className="relative">
                <input
                  id="cfg-key"
                  type={isFieldVisible('key') ? 'text' : 'password'}
                  value={config.key}
                  onChange={(e) => setConfig((prev) => ({ ...prev, key: e.target.value }))}
                  placeholder="Leave blank to auto-derive from admin + mcp"
                  autoComplete="off"
                  spellCheck={false}
                  className="w-full h-9 pl-3 pr-9 font-mono text-xs bg-slate-50 border border-slate-300 rounded-lg focus:outline-none focus:border-blue-600"
                />
                <button
                  type="button"
                  onClick={() => toggleFieldVisibility('key')}
                  aria-label={isFieldVisible('key') ? 'Hide encryption key' : 'Show encryption key'}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-500 hover:text-slate-800"
                >
                  {isFieldVisible('key') ? (
                    <EyeOff className="w-3.5 h-3.5" />
                  ) : (
                    <Eye className="w-3.5 h-3.5" />
                  )}
                </button>
              </div>
            </div>
          </div>

          {/* Hosts List */}
          <div className="pt-4 border-t border-slate-200 space-y-4">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <Server className="w-4 h-4 text-slate-600" />
                <h3 className="text-xs font-semibold text-slate-900">
                  PHP Shared Hosting Targets (<code className="font-mono">hosts</code> ·{' '}
                  {config.hosts.length})
                </h3>
              </div>
              <button
                type="button"
                onClick={addHost}
                className="h-8 px-3 bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-medium rounded-md inline-flex items-center gap-1.5 whitespace-nowrap"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Add Host</span>
              </button>
            </div>

            {config.hosts.length === 0 ? (
              <p className="text-xs text-slate-500 bg-slate-50 border border-dashed border-slate-200 rounded-lg p-4">
                No host entries configured yet. Import an existing token above or click{' '}
                <span className="font-medium text-slate-700">Add Host</span> to bundle a PHP
                endpoint into <code className="font-mono">PAPIHOST_CONFIG</code>.
              </p>
            ) : (
              <div className="space-y-4">
                {config.hosts.map((host, idx) => {
                  const secretFieldKey = `host-secret-${idx}`;
                  return (
                    <div
                      key={idx}
                      className="p-4 bg-slate-50 border border-slate-200 rounded-lg space-y-3"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-slate-800">
                          Host #{idx + 1}
                          {host.name ? ` · ${host.name}` : ''}
                        </span>
                        <button
                          type="button"
                          onClick={() => removeHost(idx)}
                          className="text-xs text-red-600 hover:text-red-700 inline-flex items-center gap-1"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          <span>Remove</span>
                        </button>
                      </div>

                      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                        <div>
                          <label className="block text-[11px] font-medium text-slate-600 mb-1">
                            Host Name
                          </label>
                          <input
                            type="text"
                            value={host.name}
                            onChange={(e) => updateHost(idx, { name: e.target.value })}
                            placeholder="Production Shared Host"
                            className="w-full h-9 px-3 text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-blue-600"
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] font-medium text-slate-600 mb-1">
                            PHP Endpoint URL
                          </label>
                          <input
                            type="url"
                            value={host.url}
                            onChange={(e) => updateHost(idx, { url: e.target.value })}
                            placeholder="https://example.com/api.php"
                            className="w-full h-9 px-3 font-mono text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-blue-600"
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] font-medium text-slate-600 mb-1">
                            API Key (<code className="font-mono">key</code>)
                          </label>
                          <input
                            type="text"
                            value={host.key}
                            onChange={(e) => updateHost(idx, { key: e.target.value })}
                            placeholder="pk_..."
                            spellCheck={false}
                            className="w-full h-9 px-3 font-mono text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-blue-600"
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] font-medium text-slate-600 mb-1">
                            HMAC Secret (<code className="font-mono">secret</code>)
                          </label>
                          <div className="relative">
                            <input
                              type={isFieldVisible(secretFieldKey) ? 'text' : 'password'}
                              value={host.secret}
                              onChange={(e) => updateHost(idx, { secret: e.target.value })}
                              placeholder="64-char hex HMAC secret"
                              autoComplete="off"
                              spellCheck={false}
                              className="w-full h-9 pl-3 pr-9 font-mono text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-blue-600"
                            />
                            <button
                              type="button"
                              onClick={() => toggleFieldVisibility(secretFieldKey)}
                              aria-label={
                                isFieldVisible(secretFieldKey)
                                  ? 'Hide host HMAC secret'
                                  : 'Show host HMAC secret'
                              }
                              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-500 hover:text-slate-800"
                            >
                              {isFieldVisible(secretFieldKey) ? (
                                <EyeOff className="w-3.5 h-3.5" />
                              ) : (
                                <Eye className="w-3.5 h-3.5" />
                              )}
                            </button>
                          </div>
                        </div>
                        <div>
                          <label className="block text-[11px] font-medium text-slate-600 mb-1">
                            Environment
                          </label>
                          <select
                            value={host.env}
                            onChange={(e) =>
                              updateHost(idx, {
                                env: e.target.value as 'production' | 'staging' | 'development',
                              })
                            }
                            className="w-full h-9 px-3 text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-blue-600"
                          >
                            <option value="production">production</option>
                            <option value="staging">staging</option>
                            <option value="development">development</option>
                          </select>
                        </div>
                        <div className="flex items-end pb-1.5">
                          <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={host.ro}
                              onChange={(e) => updateHost(idx, { ro: e.target.checked })}
                              className="rounded border-slate-300 text-blue-600 focus:ring-blue-600"
                            />
                            <span>Read-only host (<code className="font-mono">ro: true</code>)</span>
                          </label>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </section>

        {/* Step 3: Export */}
        <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-200">
            <h2 className="font-display text-sm font-semibold text-slate-900">
              3. Export Updated <code className="font-mono">PAPIHOST_CONFIG</code>
            </h2>

            <div className="flex flex-wrap items-center gap-2">
              <div className="inline-flex items-center p-0.5 bg-slate-100 rounded-lg">
                <button
                  type="button"
                  onClick={() => setExportFormat('token')}
                  className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                    exportFormat === 'token'
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Compact Token (phcfg_)
                </button>
                <button
                  type="button"
                  onClick={() => setExportFormat('json')}
                  className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                    exportFormat === 'json'
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  JSON Format
                </button>
              </div>

              <button
                type="button"
                disabled={!hasPayloadContent || validationWarnings.length > 0}
                onClick={() => void copyToClipboard('export', exportedValue)}
                className="h-8 px-3 bg-blue-600 hover:bg-blue-700 disabled:bg-slate-300 text-white text-xs font-medium rounded-md inline-flex items-center gap-1.5 whitespace-nowrap"
              >
                {copiedKey === 'export' ? (
                  <Check className="w-3.5 h-3.5" />
                ) : (
                  <Copy className="w-3.5 h-3.5" />
                )}
                <span>{copiedKey === 'export' ? 'Copied Value' : 'Copy PAPIHOST_CONFIG'}</span>
              </button>
            </div>
          </div>

          {validationWarnings.length > 0 && (
            <div
              role="alert"
              className="p-3.5 bg-amber-50 border border-amber-200 rounded-lg space-y-1.5"
            >
              <div className="flex items-center gap-1.5 text-xs font-semibold text-amber-900">
                <AlertTriangle className="w-4 h-4 text-amber-600" />
                <span>Fix validation issues before pasting into Secrets:</span>
              </div>
              <ul className="list-disc pl-5 text-xs text-amber-800 space-y-0.5">
                {validationWarnings.map((warning, idx) => (
                  <li key={idx}>{warning}</li>
                ))}
              </ul>
            </div>
          )}

          <pre
            data-testid="config-export-output"
            className="p-4 bg-slate-950 text-slate-100 font-mono text-xs leading-relaxed rounded-lg overflow-auto max-h-[260px] whitespace-pre-wrap break-all"
          >
            <code>
              {hasPayloadContent
                ? exportedValue
                : '// Import an existing PAPIHOST_CONFIG value or edit fields above to generate your updated secret.'}
            </code>
          </pre>

          <p className="text-xs text-slate-500 leading-relaxed">
            Copy the generated value above and paste it into your{' '}
            <code className="font-mono text-slate-800">PAPIHOST_CONFIG</code> environment variable
            in Google AI Studio Secrets (or your hosting provider), then redeploy/restart to apply.
            Remember to also update <code className="font-mono text-slate-800">config.php</code> on
            your PHP server if you rotate a host API key or HMAC secret.
          </p>
        </section>
      </main>
    </div>
  );
}
