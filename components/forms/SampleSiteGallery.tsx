'use client';

import React, { useMemo, useState } from 'react';
import {
  Check,
  Download,
  FileArchive,
  FileCode2,
  FileJson,
  Layers,
  Mail,
  SlidersHorizontal,
  Upload,
} from 'lucide-react';
import type { DomainFormSpec } from '@/lib/formSchema';
import {
  SAMPLE_ACCENT_SWATCHES,
  SAMPLE_SITES,
  buildSampleSiteFiles,
  generateSampleSiteZipBlob,
  type SampleSiteCustomization,
  type SampleSiteDefinition,
  type SampleSiteId,
} from '@/lib/sampleSites';

interface SampleSiteGalleryProps {
  /** Available email aliases from live `domains.forms.capabilities` (falls back to ['default']) */
  emailAliases?: string[];
  /** Whether capabilities were verified against a live PHP host */
  capabilitiesLoaded?: boolean;
  /** Disable primary action while host staging is busy */
  busy?: boolean;
  /** Optional primary action to stage/publish directly into DomainZipPicker */
  onStageSampleFile?: (file: File, sample: SampleSiteDefinition) => Promise<void> | void;
  /** Optional action to load a sample's form spec into the visual Form Builder */
  onEditFormInBuilder?: (spec: DomainFormSpec, sample: SampleSiteDefinition) => void;
  /** Compact density inside DomainZipPicker */
  compact?: boolean;
}

export default function SampleSiteGallery({
  emailAliases = [],
  capabilitiesLoaded = false,
  busy = false,
  onStageSampleFile,
  onEditFormInBuilder,
  compact = false,
}: SampleSiteGalleryProps) {
  const availableAliases = useMemo(() => {
    const cleaned = emailAliases.map((a) => a.trim().toLowerCase()).filter(Boolean);
    return cleaned.length > 0 ? Array.from(new Set(cleaned)) : ['default'];
  }, [emailAliases]);

  const [selectedId, setSelectedId] = useState<SampleSiteId>(SAMPLE_SITES[0].id);
  const selectedSample = useMemo(
    () => SAMPLE_SITES.find((s) => s.id === selectedId) ?? SAMPLE_SITES[0],
    [selectedId]
  );

  // Per-sample draft customization keyed by sample ID so switching cards preserves edits
  const [drafts, setDrafts] = useState<Record<string, SampleSiteCustomization>>({});
  const [workingAction, setWorkingAction] = useState<'stage' | 'download' | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const currentDraft = drafts[selectedSample.id] ?? {};
  const siteName = currentDraft.siteName ?? selectedSample.defaultSiteName;
  const tagline = currentDraft.tagline ?? selectedSample.defaultTagline;
  const accentColor = currentDraft.accentColor ?? selectedSample.defaultAccentColor;
  const enableEmail = Boolean(currentDraft.enableEmail);
  const emailAlias = currentDraft.emailAlias ?? availableAliases[0] ?? 'default';

  const activeCustomization: SampleSiteCustomization = useMemo(
    () => ({
      siteName,
      tagline,
      accentColor,
      enableEmail,
      emailAlias,
    }),
    [siteName, tagline, accentColor, enableEmail, emailAlias]
  );

  const previewBuild = useMemo(
    () => buildSampleSiteFiles(selectedSample.id, activeCustomization),
    [selectedSample.id, activeCustomization]
  );

  function updateDraft(patch: Partial<SampleSiteCustomization>) {
    setFeedback(null);
    setDrafts((prev) => ({
      ...prev,
      [selectedSample.id]: {
        ...(prev[selectedSample.id] ?? {}),
        ...patch,
      },
    }));
  }

  async function handleDownloadZip() {
    setWorkingAction('download');
    setFeedback(null);
    try {
      const { built, blob } = await generateSampleSiteZipBlob(
        selectedSample.id,
        activeCustomization
      );
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = built.zipFileName;
      a.click();
      URL.revokeObjectURL(url);
      setFeedback(
        `Downloaded ${built.zipFileName} (${Object.keys(built.files).length} files, ${built.forms.length} form${built.forms.length === 1 ? '' : 's'}).`
      );
    } finally {
      setWorkingAction(null);
    }
  }

  async function handleStageSample() {
    if (!onStageSampleFile) return;
    setWorkingAction('stage');
    setFeedback(null);
    try {
      const { built, blob } = await generateSampleSiteZipBlob(
        selectedSample.id,
        activeCustomization
      );
      const file = new File([blob], built.zipFileName, { type: 'application/zip' });
      await onStageSampleFile(file, selectedSample);
    } finally {
      setWorkingAction(null);
    }
  }

  const isDisabled = busy || workingAction !== null;

  return (
    <div className="space-y-4">
      {/* Sample Cards Grid */}
      <div
        className={`grid grid-cols-1 ${
          compact ? 'md:grid-cols-2 gap-2.5' : 'md:grid-cols-2 gap-3.5'
        }`}
      >
        {SAMPLE_SITES.map((sample) => {
          const isSelected = sample.id === selectedSample.id;
          return (
            <button
              key={sample.id}
              type="button"
              onClick={() => {
                setSelectedId(sample.id);
                setFeedback(null);
              }}
              className={`text-left rounded-lg border p-3.5 transition-colors flex flex-col justify-between gap-2.5 ${
                isSelected
                  ? 'border-blue-600 bg-blue-50/50 ring-1 ring-blue-600/20'
                  : 'border-slate-200 bg-white hover:border-slate-300 hover:bg-slate-50/60'
              }`}
            >
              <div className="space-y-1.5">
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <span
                      className="w-2.5 h-2.5 rounded-sm shrink-0"
                      style={{ backgroundColor: sample.defaultAccentColor }}
                      aria-hidden="true"
                    />
                    <span className="text-xs font-semibold text-slate-900 truncate">
                      {sample.name}
                    </span>
                  </div>
                  {isSelected && (
                    <span className="inline-flex items-center gap-1 text-[11px] font-medium text-blue-700 shrink-0">
                      <Check className="w-3.5 h-3.5" />
                      <span>Selected</span>
                    </span>
                  )}
                </div>

                <p className="text-[11px] text-slate-600 leading-relaxed">
                  {sample.summary}
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 pt-2 border-t border-slate-100 text-[11px] text-slate-500">
                <span className="font-medium text-slate-700">{sample.category}</span>
                <span className="text-slate-300" aria-hidden="true">·</span>
                <span className="font-mono">
                  {sample.pages.length} {sample.pages.length === 1 ? 'page' : 'pages'}
                </span>
                <span className="text-slate-300" aria-hidden="true">·</span>
                <span className="font-mono text-emerald-700">
                  {sample.formIds.map((id) => `${id}.json`).join(', ')}
                </span>
              </div>
            </button>
          );
        })}
      </div>

      {/* Lightweight Pre-Publish Customization Drawer */}
      <div className="bg-white border border-slate-200 rounded-lg p-4 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
          <div className="flex items-center gap-2 min-w-0">
            <SlidersHorizontal className="w-4 h-4 text-blue-600 shrink-0" />
            <div>
              <h4 className="text-xs font-semibold text-slate-900">
                Customize &ldquo;{selectedSample.name}&rdquo;
              </h4>
              <p className="text-[11px] text-slate-500">
                Updates HTML copy, CSS accent variable, and embedded{' '}
                <code className="font-mono text-slate-700">.papihost/forms/*.json</code> before
                packaging.
              </p>
            </div>
          </div>

          <span className="text-[11px] font-mono text-slate-500 tabular-nums">
            {Object.keys(previewBuild.files).length} files · {previewBuild.forms.length} form
            {previewBuild.forms.length === 1 ? '' : 's'}
          </span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
          <div className="sm:col-span-5">
            <label
              htmlFor={`sample-site-name-${selectedSample.id}`}
              className="block text-[11px] font-medium text-slate-700 mb-1"
            >
              Site / Brand Name
            </label>
            <input
              id={`sample-site-name-${selectedSample.id}`}
              type="text"
              maxLength={80}
              value={siteName}
              onChange={(e) => updateDraft({ siteName: e.target.value })}
              placeholder={selectedSample.defaultSiteName}
              className="w-full h-9 px-3 text-xs bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:border-blue-600"
            />
          </div>

          <div className="sm:col-span-7">
            <label
              htmlFor={`sample-site-tagline-${selectedSample.id}`}
              className="block text-[11px] font-medium text-slate-700 mb-1"
            >
              Hero Tagline
            </label>
            <input
              id={`sample-site-tagline-${selectedSample.id}`}
              type="text"
              maxLength={180}
              value={tagline}
              onChange={(e) => updateDraft({ tagline: e.target.value })}
              placeholder={selectedSample.defaultTagline}
              className="w-full h-9 px-3 text-xs bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:border-blue-600"
            />
          </div>

          {/* Accent Color Picker */}
          <div className="sm:col-span-6">
            <span className="block text-[11px] font-medium text-slate-700 mb-1.5">
              Brand Accent Color
            </span>
            <div className="flex flex-wrap items-center gap-1.5">
              {SAMPLE_ACCENT_SWATCHES.map((swatch) => {
                const active = accentColor.toLowerCase() === swatch.value;
                return (
                  <button
                    key={swatch.value}
                    type="button"
                    title={swatch.label}
                    aria-label={`Select ${swatch.label} accent color`}
                    onClick={() => updateDraft({ accentColor: swatch.value })}
                    className={`w-6 h-6 rounded-md border transition-transform ${
                      active
                        ? 'border-slate-900 ring-2 ring-slate-900/20 scale-105'
                        : 'border-slate-300 hover:scale-105'
                    }`}
                    style={{ backgroundColor: swatch.value }}
                  />
                );
              })}
              <input
                type="text"
                aria-label="Custom hex accent color"
                value={accentColor}
                maxLength={7}
                onChange={(e) => updateDraft({ accentColor: e.target.value })}
                className="h-7 w-24 px-2 text-xs font-mono bg-slate-50 border border-slate-300 rounded-md text-slate-900 focus:outline-none focus:border-blue-600"
              />
            </div>
          </div>

          {/* Email Notification Action Wiring */}
          <div className="sm:col-span-6">
            <div className="flex items-center justify-between gap-2 mb-1">
              <label className="inline-flex items-center gap-1.5 text-[11px] font-medium text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={enableEmail}
                  onChange={(e) => updateDraft({ enableEmail: e.target.checked })}
                  className="rounded border-slate-300 text-blue-600 focus:ring-blue-600"
                />
                <Mail className="w-3.5 h-3.5 text-slate-500" />
                <span>Also notify via email alias</span>
              </label>
              <span className="text-[10px] text-slate-400">
                {capabilitiesLoaded ? 'Live server aliases' : 'SQLite save_db always on'}
              </span>
            </div>

            {enableEmail ? (
              <select
                aria-label="Email notification alias"
                value={emailAlias}
                onChange={(e) => updateDraft({ emailAlias: e.target.value })}
                className="w-full h-8 px-2.5 text-xs font-mono bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:border-blue-600"
              >
                {availableAliases.map((alias) => (
                  <option key={alias} value={alias}>
                    {alias}
                  </option>
                ))}
              </select>
            ) : (
              <p className="text-[11px] text-slate-500 leading-snug">
                Defaults to <code className="font-mono text-slate-700">save_db</code> (per-domain
                SQLite) so it works immediately with zero SMTP setup.
              </p>
            )}
          </div>
        </div>

        {/* Archive Manifest Strip */}
        <div className="bg-slate-50 border border-slate-200 rounded-lg px-3 py-2.5 space-y-1.5">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-slate-600">
            <span className="inline-flex items-center gap-1 font-medium text-slate-800">
              <Layers className="w-3.5 h-3.5 text-slate-500" />
              <span>Archive Contents:</span>
            </span>
            {Object.keys(previewBuild.files)
              .sort()
              .map((filePath) => (
                <code
                  key={filePath}
                  className={`font-mono px-1.5 py-0.5 rounded border text-[11px] ${
                    filePath.startsWith('.papihost/forms/')
                      ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                      : 'bg-white border-slate-200 text-slate-700'
                  }`}
                >
                  {filePath}
                </code>
              ))}
          </div>
        </div>

        {/* Action Buttons */}
        <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
          <div className="flex flex-wrap items-center gap-2">
            {onStageSampleFile && (
              <button
                type="button"
                disabled={isDisabled}
                onClick={() => void handleStageSample()}
                className="h-9 px-3.5 bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white rounded-lg text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap"
              >
                <Upload className="w-3.5 h-3.5" />
                <span>
                  {workingAction === 'stage'
                    ? 'Building & Staging...'
                    : 'Stage Sample ZIP for Publish'}
                </span>
              </button>
            )}

            <button
              type="button"
              disabled={isDisabled}
              onClick={() => void handleDownloadZip()}
              className={`h-9 px-3.5 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap disabled:opacity-50 ${
                onStageSampleFile
                  ? 'bg-white hover:bg-slate-50 border border-slate-300 text-slate-800'
                  : 'bg-blue-600 hover:bg-blue-700 text-white'
              }`}
            >
              {onStageSampleFile ? (
                <Download className="w-3.5 h-3.5" />
              ) : (
                <FileArchive className="w-3.5 h-3.5" />
              )}
              <span>
                {workingAction === 'download'
                  ? 'Building ZIP...'
                  : `Download ${previewBuild.zipFileName}`}
              </span>
            </button>

            {onEditFormInBuilder &&
              previewBuild.forms.map((form) => (
                <button
                  key={form.id}
                  type="button"
                  onClick={() => onEditFormInBuilder(form, selectedSample)}
                  className="h-9 px-3 bg-white hover:bg-slate-50 border border-slate-300 text-slate-700 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap"
                >
                  <FileJson className="w-3.5 h-3.5 text-blue-600" />
                  <span>
                    {previewBuild.forms.length > 1
                      ? `Edit "${form.id}" in Builder`
                      : 'Edit Form in Builder'}
                  </span>
                </button>
              ))}
          </div>

          <a
            href={`/api/samples/${selectedSample.id}/zip?siteName=${encodeURIComponent(
              siteName
            )}&tagline=${encodeURIComponent(tagline)}&accentColor=${encodeURIComponent(
              accentColor
            )}${enableEmail ? `&enableEmail=1&emailAlias=${encodeURIComponent(emailAlias)}` : ''}`}
            download={previewBuild.zipFileName}
            className="text-[11px] font-mono text-slate-500 hover:text-blue-600 inline-flex items-center gap-1 whitespace-nowrap"
          >
            <FileCode2 className="w-3.5 h-3.5" />
            <span>Direct API ZIP link</span>
          </a>
        </div>

        {feedback && (
          <div
            role="status"
            className="text-xs text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg px-3 py-2 flex items-center gap-1.5"
          >
            <Check className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
            <span>{feedback}</span>
          </div>
        )}
      </div>
    </div>
  );
}
