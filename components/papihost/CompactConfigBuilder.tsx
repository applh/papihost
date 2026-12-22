'use client';

import React, { useMemo, useState } from 'react';
import { Check, Copy, Layers, RefreshCw } from 'lucide-react';
import { encodeCompactConfigToken, generateRandomHex } from './types';

interface CompactConfigBuilderProps {
  apiKey: string;
  hmacSecret: string;
  mcpToken?: string;
  onMcpTokenChange?: (value: string) => void;
  readOnly: boolean;
}

export default function CompactConfigBuilder({
  apiKey,
  hmacSecret,
  mcpToken: controlledMcpToken,
  onMcpTokenChange,
  readOnly,
}: CompactConfigBuilderProps) {
  const [hostName, setHostName] = useState('Production Shared Host');
  const [hostUrl, setHostUrl] = useState('https://applh.com');
  const [adminPasscode, setAdminPasscode] = useState(() => `ph_adm_${generateRandomHex(10)}`);
  const [localMcpToken, setLocalMcpToken] = useState(() => `ph_mcp_${generateRandomHex(18)}`);
  const [format, setFormat] = useState<'token' | 'json'>('token');
  const [copied, setCopied] = useState<string | null>(null);

  const mcpToken = controlledMcpToken !== undefined ? controlledMcpToken : localMcpToken;
  const setMcpToken = (next: string) => {
    if (onMcpTokenChange) {
      onMcpTokenChange(next);
    } else {
      setLocalMcpToken(next);
    }
  };

  const compactPayload = useMemo(() => {
    const trimmedUrl = hostUrl.trim();
    const payload: Record<string, unknown> = {
      admin: adminPasscode.trim(),
      mcp: mcpToken.trim(),
    };

    if (trimmedUrl && apiKey.trim() && hmacSecret.trim()) {
      payload.hosts = [
        {
          name: hostName.trim() || 'Shared Host',
          url: trimmedUrl,
          key: apiKey.trim(),
          secret: hmacSecret.trim(),
          ...(readOnly ? { ro: true } : {}),
        },
      ];
    }

    return payload;
  }, [adminPasscode, mcpToken, hostName, hostUrl, apiKey, hmacSecret, readOnly]);

  const encodedOutput = useMemo(() => {
    if (format === 'json') {
      return JSON.stringify(compactPayload, null, 2);
    }
    return encodeCompactConfigToken(compactPayload);
  }, [compactPayload, format]);

  function regenerateAllSecrets() {
    setAdminPasscode(`ph_adm_${generateRandomHex(10)}`);
    setMcpToken(`ph_mcp_${generateRandomHex(18)}`);
  }

  async function copyValue(key: string, value: string) {
    await navigator.clipboard.writeText(value);
    setCopied(key);
    setTimeout(() => setCopied(null), 1800);
  }

  return (
    <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-slate-200">
        <div>
          <div className="flex items-center gap-2">
            <Layers className="w-4 h-4 text-blue-600" />
            <h2 className="font-display text-sm font-semibold text-slate-900">
              Single-Secret Google AI Studio Setup (<span className="font-mono">PAPIHOST_CONFIG</span>)
            </h2>
          </div>
          <p className="mt-1 text-xs text-slate-500">
            Bundles admin passcode, MCP token, derived encryption key, and your PHP host credentials into 1 environment variable instead of 7.
          </p>
        </div>

        <button
          type="button"
          onClick={regenerateAllSecrets}
          className="h-8 px-3 bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-medium rounded-md inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 self-start"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          <span>Regenerate Tokens</span>
        </button>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div>
          <label htmlFor="compact-host-name" className="block text-xs font-medium text-slate-700 mb-1">
            Host Label
          </label>
          <input
            id="compact-host-name"
            type="text"
            value={hostName}
            onChange={(e) => setHostName(e.target.value)}
            placeholder="applh.com (IONOS)"
            className="w-full h-9 px-3 text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-blue-600"
          />
        </div>
        <div>
          <label htmlFor="compact-host-url" className="block text-xs font-medium text-slate-700 mb-1">
            Live PHP Endpoint URL
          </label>
          <input
            id="compact-host-url"
            type="url"
            value={hostUrl}
            onChange={(e) => setHostUrl(e.target.value)}
            placeholder="https://applh.com"
            className="w-full h-9 px-3 font-mono text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-blue-600"
          />
        </div>
        <div>
          <label htmlFor="compact-admin-pass" className="block text-xs font-medium text-slate-700 mb-1">
            Admin Passcode
          </label>
          <input
            id="compact-admin-pass"
            type="text"
            value={adminPasscode}
            onChange={(e) => setAdminPasscode(e.target.value)}
            className="w-full h-9 px-3 font-mono text-xs bg-slate-50 border border-slate-300 rounded-lg focus:outline-none focus:border-blue-600"
          />
        </div>
        <div>
          <label htmlFor="compact-mcp-token" className="block text-xs font-medium text-slate-700 mb-1">
            MCP Bearer Token
          </label>
          <input
            id="compact-mcp-token"
            type="text"
            value={mcpToken}
            onChange={(e) => setMcpToken(e.target.value)}
            className="w-full h-9 px-3 font-mono text-xs bg-slate-50 border border-slate-300 rounded-lg focus:outline-none focus:border-blue-600"
          />
        </div>
      </div>

      <div className="space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="inline-flex items-center p-0.5 bg-slate-100 rounded-lg">
            <button
              type="button"
              onClick={() => setFormat('token')}
              className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                format === 'token'
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Compact Token (Recommended)
            </button>
            <button
              type="button"
              onClick={() => setFormat('json')}
              className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                format === 'json'
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              JSON Preview
            </button>
          </div>

          <button
            type="button"
            onClick={() => void copyValue('cfg', encodedOutput)}
            className="h-8 px-3 bg-blue-600 hover:bg-blue-700 text-white text-xs font-medium rounded-md inline-flex items-center gap-1.5 whitespace-nowrap"
          >
            {copied === 'cfg' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
            <span>{copied === 'cfg' ? 'Copied Value' : 'Copy PAPIHOST_CONFIG'}</span>
          </button>
        </div>

        <pre
          data-testid="compact-config-output"
          className="p-3.5 bg-slate-950 text-slate-100 font-mono text-xs leading-relaxed rounded-lg overflow-auto max-h-[180px] whitespace-pre-wrap break-all"
        >
          <code>{encodedOutput}</code>
        </pre>

        <p className="text-xs text-slate-500 leading-relaxed">
          Add one secret named <span className="font-mono text-slate-800">PAPIHOST_CONFIG</span> in
          Google AI Studio Secrets and paste the value above (plus optional{' '}
          <span className="font-mono text-slate-800">PAPIHOST_MCP_TOKEN</span> for the Direct PHP{' '}
          <span className="font-mono">/mcp</span> tester). Synced with the API Key, HMAC Secret, and
          MCP Token generated above.
        </p>
      </div>
    </section>
  );
}
