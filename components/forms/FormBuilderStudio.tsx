'use client';

import React, { useMemo, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Code2,
  FileArchive,
  FileJson,
  LayoutList,
  Palette,
  Save,
  ServerCog,
} from 'lucide-react';
import {
  FORM_TEMPLATES,
  validateFormSpec,
  type DomainFormSpec,
} from '@/lib/formSchema';
import BackendPipelinePanel from './BackendPipelinePanel';
import ExportEmbedPanel from './ExportEmbedPanel';
import FieldEditorPanel from './FieldEditorPanel';
import LiveFormPreview from './LiveFormPreview';
import SampleSiteGallery from './SampleSiteGallery';

type StudioTab = 'fields' | 'design' | 'backend' | 'export' | 'samples';

interface FormBuilderStudioProps {
  initialSpec?: DomainFormSpec;
  targetHost?: string;
  emailAliases?: string[];
  webhookAliases?: string[];
  saving?: boolean;
  onSaveToDomain?: (spec: DomainFormSpec) => Promise<void> | void;
}

function cloneSpec(spec: DomainFormSpec): DomainFormSpec {
  return JSON.parse(JSON.stringify(spec)) as DomainFormSpec;
}

export default function FormBuilderStudio({
  initialSpec,
  targetHost,
  emailAliases = [],
  webhookAliases = [],
  saving = false,
  onSaveToDomain,
}: FormBuilderStudioProps) {
  const [spec, setSpec] = useState<DomainFormSpec>(() =>
    cloneSpec(initialSpec || FORM_TEMPLATES[0].spec)
  );
  const [activeTab, setActiveTab] = useState<StudioTab>('fields');
  const [showErrors, setShowErrors] = useState(false);

  const validation = useMemo(() => validateFormSpec(spec), [spec]);

  function handleTemplateChange(templateKey: string) {
    const found = FORM_TEMPLATES.find((t) => t.key === templateKey);
    if (!found) return;
    setSpec(cloneSpec(found.spec));
    setShowErrors(false);
  }

  function handleQuickDownloadJson() {
    const blob = new Blob([JSON.stringify(spec, null, 2) + '\n'], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${spec.id || 'form'}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }

  async function handleSave() {
    if (!onSaveToDomain) return;
    if (!validation.ok || !validation.normalized) {
      setShowErrors(true);
      return;
    }
    await onSaveToDomain(validation.normalized);
  }

  const tabs: Array<{
    id: StudioTab;
    label: string;
    icon: React.ComponentType<{ className?: string }>;
  }> = [
    { id: 'fields', label: `Fields (${spec.public.fields.length})`, icon: LayoutList },
    { id: 'design', label: 'Design & Copy', icon: Palette },
    {
      id: 'backend',
      label: `Backend (${spec.private.actions.length})`,
      icon: ServerCog,
    },
    { id: 'export', label: 'Export & JSON', icon: Code2 },
    { id: 'samples', label: 'Starter Sites (4)', icon: FileArchive },
  ];

  return (
    <div className="space-y-5">
      {/* Studio Control Bar */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div className="flex flex-wrap items-center gap-3">
          <div>
            <label
              htmlFor="studio-form-id"
              className="block text-[11px] font-medium uppercase tracking-wider text-slate-500 mb-1"
            >
              Form ID
            </label>
            <input
              id="studio-form-id"
              type="text"
              value={spec.id}
              onChange={(e) =>
                setSpec((prev) => ({
                  ...prev,
                  id: e.target.value.toLowerCase().replace(/[^a-z0-9_-]/g, ''),
                }))
              }
              className="h-9 w-44 px-2.5 text-sm font-mono bg-slate-50 border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:border-blue-600"
            />
          </div>

          <div>
            <label
              htmlFor="studio-template"
              className="block text-[11px] font-medium uppercase tracking-wider text-slate-500 mb-1"
            >
              Starter Template
            </label>
            <select
              id="studio-template"
              value=""
              onChange={(e) => {
                if (e.target.value) handleTemplateChange(e.target.value);
              }}
              className="h-9 px-2.5 text-xs bg-white border border-slate-300 rounded-lg text-slate-800 focus:outline-none focus:border-blue-600"
            >
              <option value="">Load template...</option>
              {FORM_TEMPLATES.map((t) => (
                <option key={t.key} value={t.key}>
                  {t.name}
                </option>
              ))}
            </select>
          </div>

          <div className="pt-4 lg:pt-4">
            {validation.ok ? (
              <div className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700">
                <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                <span>Schema v1.0 valid</span>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setShowErrors((v) => !v)}
                className="inline-flex items-center gap-1.5 text-xs font-medium text-rose-700 hover:text-rose-800"
              >
                <AlertCircle className="w-4 h-4 text-rose-600" />
                <span>
                  {validation.errors.length} schema{' '}
                  {validation.errors.length === 1 ? 'issue' : 'issues'}
                </span>
              </button>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleQuickDownloadJson}
            className="h-9 px-3 bg-white hover:bg-slate-50 border border-slate-300 text-slate-700 text-xs font-medium rounded-lg transition-colors inline-flex items-center gap-1.5 whitespace-nowrap"
          >
            <FileJson className="w-3.5 h-3.5 text-blue-600" />
            <span>Export JSON</span>
          </button>

          {onSaveToDomain && (
            <button
              type="button"
              onClick={handleSave}
              disabled={saving || !validation.ok}
              className="h-9 px-3.5 bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-xs font-medium rounded-lg transition-colors inline-flex items-center gap-1.5 whitespace-nowrap"
            >
              <Save className="w-3.5 h-3.5" />
              <span>
                {saving
                  ? 'Saving...'
                  : targetHost
                    ? `Save to ${targetHost}`
                    : 'Save Form'}
              </span>
            </button>
          )}
        </div>
      </div>

      {/* Expandable validation error banner */}
      {!validation.ok && showErrors && (
        <div
          role="alert"
          className="p-3.5 bg-rose-50 border border-rose-200 rounded-xl text-xs text-rose-800 space-y-1"
        >
          <div className="font-semibold">Fix these schema issues before saving or exporting:</div>
          <ul className="list-disc pl-5 space-y-0.5">
            {validation.errors.map((err, i) => (
              <li key={i}>{err}</li>
            ))}
          </ul>
        </div>
      )}

      {/* Main 2-Column Workspace */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* Left Editor Workspace */}
        <div className="lg:col-span-7 bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-3 pt-2.5 border-b border-slate-200 flex items-center gap-1 overflow-x-auto bg-slate-50/70">
            {tabs.map((tab) => {
              const Icon = tab.icon;
              const isActive = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  className={`px-3 py-2 text-xs font-medium border-b-2 transition-colors inline-flex items-center gap-1.5 whitespace-nowrap ${
                    isActive
                      ? 'border-blue-600 text-blue-700 bg-white rounded-t-lg'
                      : 'border-transparent text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5 shrink-0" />
                  <span>{tab.label}</span>
                </button>
              );
            })}
          </div>

          <div className="p-4 sm:p-5">
            {activeTab === 'fields' && (
              <FieldEditorPanel
                fields={spec.public.fields}
                onChange={(fields) =>
                  setSpec((prev) => ({
                    ...prev,
                    public: { ...prev.public, fields },
                  }))
                }
              />
            )}

            {activeTab === 'design' && (
              <div className="space-y-4">
                <div>
                  <label
                    htmlFor="design-title"
                    className="block text-xs font-medium text-slate-700 mb-1"
                  >
                    Form title
                  </label>
                  <input
                    id="design-title"
                    type="text"
                    value={spec.public.title}
                    onChange={(e) =>
                      setSpec((prev) => ({
                        ...prev,
                        public: { ...prev.public, title: e.target.value },
                      }))
                    }
                    className="w-full h-9 px-3 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-blue-600"
                  />
                </div>

                <div>
                  <label
                    htmlFor="design-desc"
                    className="block text-xs font-medium text-slate-700 mb-1"
                  >
                    Subtitle / description
                  </label>
                  <textarea
                    id="design-desc"
                    rows={2}
                    value={spec.public.description || ''}
                    onChange={(e) =>
                      setSpec((prev) => ({
                        ...prev,
                        public: {
                          ...prev.public,
                          description: e.target.value || undefined,
                        },
                      }))
                    }
                    className="w-full p-2.5 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-blue-600"
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label
                      htmlFor="design-submit"
                      className="block text-xs font-medium text-slate-700 mb-1"
                    >
                      Submit button label
                    </label>
                    <input
                      id="design-submit"
                      type="text"
                      value={spec.public.submit_label || 'Submit'}
                      onChange={(e) =>
                        setSpec((prev) => ({
                          ...prev,
                          public: { ...prev.public, submit_label: e.target.value },
                        }))
                      }
                      className="w-full h-9 px-3 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-blue-600"
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="design-layout"
                      className="block text-xs font-medium text-slate-700 mb-1"
                    >
                      Field layout
                    </label>
                    <select
                      id="design-layout"
                      value={spec.public.ui?.layout || 'stacked'}
                      onChange={(e) =>
                        setSpec((prev) => ({
                          ...prev,
                          public: {
                            ...prev.public,
                            ui: {
                              ...prev.public.ui,
                              layout:
                                e.target.value === 'two_column' ? 'two_column' : 'stacked',
                            },
                          },
                        }))
                      }
                      className="w-full h-9 px-3 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-blue-600"
                    >
                      <option value="stacked">Single column (stacked)</option>
                      <option value="two_column">Two-column grid</option>
                    </select>
                  </div>

                  <div>
                    <label
                      htmlFor="design-theme"
                      className="block text-xs font-medium text-slate-700 mb-1"
                    >
                      Surface theme
                    </label>
                    <select
                      id="design-theme"
                      value={spec.public.ui?.theme || 'inherit'}
                      onChange={(e) =>
                        setSpec((prev) => ({
                          ...prev,
                          public: {
                            ...prev.public,
                            ui: {
                              ...prev.public.ui,
                              theme:
                                e.target.value === 'light' || e.target.value === 'dark'
                                  ? e.target.value
                                  : 'inherit',
                            },
                          },
                        }))
                      }
                      className="w-full h-9 px-3 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-blue-600"
                    >
                      <option value="inherit">Inherit host site CSS (Light DOM)</option>
                      <option value="light">Light card</option>
                      <option value="dark">Dark card</option>
                    </select>
                  </div>

                  <div>
                    <label
                      htmlFor="design-accent"
                      className="block text-xs font-medium text-slate-700 mb-1"
                    >
                      Accent color
                    </label>
                    <div className="flex items-center gap-2">
                      <input
                        id="design-accent"
                        type="color"
                        value={spec.public.ui?.accent_color || '#2563eb'}
                        onChange={(e) =>
                          setSpec((prev) => ({
                            ...prev,
                            public: {
                              ...prev.public,
                              ui: { ...prev.public.ui, accent_color: e.target.value },
                            },
                          }))
                        }
                        className="h-9 w-12 p-1 bg-white border border-slate-300 rounded-lg cursor-pointer"
                      />
                      <input
                        type="text"
                        aria-label="Accent color hex"
                        value={spec.public.ui?.accent_color || '#2563eb'}
                        onChange={(e) =>
                          setSpec((prev) => ({
                            ...prev,
                            public: {
                              ...prev.public,
                              ui: { ...prev.public.ui, accent_color: e.target.value },
                            },
                          }))
                        }
                        className="flex-1 h-9 px-2.5 text-sm font-mono bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-blue-600"
                      />
                    </div>
                  </div>
                </div>
              </div>
            )}

            {activeTab === 'backend' && (
              <BackendPipelinePanel
                formId={spec.id}
                fields={spec.public.fields}
                privateSpec={spec.private}
                emailAliases={emailAliases}
                webhookAliases={webhookAliases}
                onChange={(nextPrivate) =>
                  setSpec((prev) => ({ ...prev, private: nextPrivate }))
                }
              />
            )}

            {activeTab === 'export' && (
              <ExportEmbedPanel
                spec={spec}
                targetHost={targetHost}
                onImportSpec={(nextSpec) => setSpec(nextSpec)}
              />
            )}

            {activeTab === 'samples' && (
              <SampleSiteGallery
                emailAliases={emailAliases}
                capabilitiesLoaded={emailAliases.length > 0}
                onEditFormInBuilder={(nextSpec) => {
                  setSpec(cloneSpec(nextSpec));
                  setShowErrors(false);
                  setActiveTab('fields');
                }}
              />
            )}
          </div>
        </div>

        {/* Right Persistent Live Preview */}
        <div className="lg:col-span-5 lg:sticky lg:top-20">
          <LiveFormPreview spec={spec} targetHost={targetHost} />
        </div>
      </div>
    </div>
  );
}
