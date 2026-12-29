'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { ArrowRight, FileCode2, KeyRound, Layers, Lock, Server, ShieldCheck, Terminal } from 'lucide-react';
import { motion } from 'motion/react';
import type { AuthStatusResponse } from './types';

interface AuthGateProps {
  authStatus: AuthStatusResponse;
  onAuthenticated: (token: string) => void;
  destinationPath?: string;
  destinationLabel?: string;
}

export default function AuthGate({
  authStatus,
  onAuthenticated,
  destinationPath,
  destinationLabel,
}: AuthGateProps) {
  const [passcode, setPasscode] = useState('');
  const [confirmPasscode, setConfirmPasscode] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isBootstrap = authStatus.mode === 'bootstrap_required';

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);

    if (isBootstrap) {
      if (passcode.length < 8) {
        setError('Passcode must be at least 8 characters.');
        return;
      }
      if (passcode !== confirmPasscode) {
        setError('Passcodes do not match.');
        return;
      }
    }

    setSubmitting(true);
    try {
      const endpoint = isBootstrap ? '/api/auth/bootstrap' : '/api/auth/login';
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ passcode }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok || !data.token) {
        setError(data.error || 'Authentication failed.');
        return;
      }
      onAuthenticated(data.token);
    } catch {
      setError('Unable to reach PapiHost authentication service.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col">
      <header className="h-14 border-b border-slate-200 bg-white px-6 flex items-center justify-between gap-8">
        <span className="font-display text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0">
          PapiHost
        </span>
        <div className="hidden sm:flex items-center gap-6 text-xs text-slate-500">
          <span>PHP 8.1+ Shared Hosting Agent</span>
          <span aria-hidden="true">·</span>
          <span>HMAC-SHA256 Signed API</span>
          <span aria-hidden="true">·</span>
          <span>MCP Streamable HTTP</span>
        </div>
        <div className="flex items-center gap-4 shrink-0">
          <Link
            href="/scaling-docs"
            className="text-xs font-medium text-slate-600 hover:text-slate-900 inline-flex items-center gap-1.5 whitespace-nowrap"
          >
            <Layers className="w-3.5 h-3.5" />
            <span>Scaling Docs</span>
          </Link>
          <Link
            href="/config-tool"
            className="text-xs font-medium text-blue-600 hover:text-blue-700 inline-flex items-center gap-1.5 whitespace-nowrap"
          >
            <FileCode2 className="w-3.5 h-3.5" />
            <span>Config Tool</span>
          </Link>
          <span className="text-xs font-medium text-slate-600 whitespace-nowrap hidden sm:inline">
            {isBootstrap ? 'Initial Setup' : 'Admin Access'}
          </span>
        </div>
      </header>

      <main className="flex-1 flex items-center justify-center px-6 py-12">
        <motion.div
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
          className="w-full max-w-5xl grid grid-cols-1 lg:grid-cols-12 gap-10 items-stretch"
        >
          <section className="lg:col-span-7 flex flex-col justify-between py-2">
            <div>
              <p className="text-xs font-medium text-blue-700 mb-3">
                Shared Hosting Automation for AI Agents
              </p>
              <h1 className="font-display text-3xl sm:text-4xl font-bold tracking-tight text-slate-900 leading-tight max-w-xl [text-wrap:balance]">
                Control PHP shared hosting over signed APIs and MCP.
              </h1>
              <p className="mt-4 text-base text-slate-600 leading-relaxed max-w-xl">
                Upload the bundled <code className="font-mono text-sm text-slate-800">php-src</code>{' '}
                agent to any IONOS, cPanel, Plesk, OVH, or Hostinger server, then manage files,
                atomic deployments, PDO databases, and logs from this console or directly from AI
                agents and Google AI Studio.
              </p>
            </div>

            <div className="mt-10 grid grid-cols-1 sm:grid-cols-3 gap-6 pt-8 border-t border-slate-200">
              <div>
                <Server className="w-4 h-4 text-blue-600 mb-2.5" />
                <h2 className="text-sm font-semibold text-slate-900">Zero-dependency PHP</h2>
                <p className="mt-1 text-xs leading-relaxed text-slate-600">
                  Pure PHP 8.1+ files in <span className="font-mono">php-src/</span> with Apache
                  hardening and automatic backup snapshots.
                </p>
              </div>
              <div>
                <ShieldCheck className="w-4 h-4 text-blue-600 mb-2.5" />
                <h2 className="text-sm font-semibold text-slate-900">Signed &amp; confined</h2>
                <p className="mt-1 text-xs leading-relaxed text-slate-600">
                  Every request uses HMAC-SHA256, replay nonces, strict path confinement, and
                  outbound address filtering.
                </p>
              </div>
              <div>
                <Terminal className="w-4 h-4 text-blue-600 mb-2.5" />
                <h2 className="text-sm font-semibold text-slate-900">Built-in MCP server</h2>
                <p className="mt-1 text-xs leading-relaxed text-slate-600">
                  Exposes 134 proxy tools at <span className="font-mono">/api/mcp</span> and 140
                  native PHP tools at <span className="font-mono">/mcp</span> with{' '}
                  <span className="font-mono">/.well-known/mcp.json</span> discovery.
                </p>
              </div>
            </div>
          </section>

          <section className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-7 flex flex-col justify-center">
            <div className="flex items-center gap-2.5 mb-2">
              {isBootstrap ? (
                <KeyRound className="w-4 h-4 text-blue-600" />
              ) : (
                <Lock className="w-4 h-4 text-blue-600" />
              )}
              <h2 className="font-display text-lg font-semibold text-slate-900">
                {isBootstrap ? 'Claim Admin Access' : 'Sign In to PapiHost'}
              </h2>
            </div>

            <p className="text-sm text-slate-600 leading-relaxed mb-6">
              {isBootstrap
                ? 'Set a one-time admin passcode for this instance, or configure everything in one secret via PAPIHOST_CONFIG in Google AI Studio Secrets.'
                : authStatus.envPasscodeActive
                  ? 'Enter the admin passcode configured in PAPIHOST_CONFIG.'
                  : 'Enter your claimed admin passcode to unlock host controls and MCP tokens.'}
            </p>

            {destinationPath && destinationPath !== '/console' && destinationPath !== '/console/overview' && (
              <div className="mb-5 px-3 py-2 bg-blue-50/70 border border-blue-200 rounded-lg text-xs text-blue-900 flex items-center justify-between gap-2">
                <span className="truncate">
                  Opens <span className="font-semibold">{destinationLabel || 'panel'}</span> after unlock
                </span>
                <span className="font-mono text-[11px] text-blue-700 shrink-0">
                  {destinationPath}
                </span>
              </div>
            )}

            <form onSubmit={handleSubmit} className="space-y-4">
              <div>
                <label
                  htmlFor="papihost-passcode"
                  className="block text-xs font-medium text-slate-700 mb-1.5"
                >
                  {isBootstrap ? 'Create Admin Passcode' : 'Admin Passcode'}
                </label>
                <input
                  id="papihost-passcode"
                  type="password"
                  required
                  autoComplete={isBootstrap ? 'new-password' : 'current-password'}
                  value={passcode}
                  onChange={(e) => setPasscode(e.target.value)}
                  placeholder={isBootstrap ? 'At least 8 characters' : 'Enter passcode'}
                  className="w-full h-10 px-3 text-sm bg-white border border-slate-300 rounded-lg text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                />
              </div>

              {isBootstrap && (
                <div>
                  <label
                    htmlFor="papihost-passcode-confirm"
                    className="block text-xs font-medium text-slate-700 mb-1.5"
                  >
                    Confirm Admin Passcode
                  </label>
                  <input
                    id="papihost-passcode-confirm"
                    type="password"
                    required
                    autoComplete="new-password"
                    value={confirmPasscode}
                    onChange={(e) => setConfirmPasscode(e.target.value)}
                    placeholder="Repeat passcode"
                    className="w-full h-10 px-3 text-sm bg-white border border-slate-300 rounded-lg text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                  />
                </div>
              )}

              {error && (
                <div
                  role="alert"
                  className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2.5"
                >
                  {error}
                </div>
              )}

              <button
                type="submit"
                disabled={submitting}
                className="w-full h-10 px-4 bg-blue-600 hover:bg-blue-700 disabled:bg-blue-400 text-white text-sm font-medium rounded-lg transition-colors flex items-center justify-center gap-2 whitespace-nowrap"
              >
                <span>
                  {submitting
                    ? 'Verifying...'
                    : isBootstrap
                      ? 'Save Passcode & Open Console'
                      : 'Unlock Console'}
                </span>
                <ArrowRight className="w-4 h-4" />
              </button>
            </form>

            <div className="mt-5 pt-4 border-t border-slate-200 flex flex-col gap-2">
              <Link
                href="/config-tool"
                className="text-xs font-medium text-blue-600 hover:text-blue-700 inline-flex items-center gap-1.5"
              >
                <FileCode2 className="w-3.5 h-3.5" />
                <span>Need to decode or update PAPIHOST_CONFIG? Open Import / Export Tool</span>
              </Link>
              <p className="text-xs text-slate-500 leading-relaxed">
                Session tokens are kept strictly in browser memory and never written to local storage.
              </p>
            </div>
          </section>
        </motion.div>
      </main>
    </div>
  );
}
