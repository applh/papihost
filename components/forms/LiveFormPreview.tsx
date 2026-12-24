'use client';

import React, { useMemo, useState } from 'react';
import {
  CheckCircle2,
  Eye,
  Lock,
  RotateCcw,
  Terminal,
} from 'lucide-react';
import {
  evaluateCondition,
  extractPublicProjection,
  simulateBackendExecution,
  validateFormSubmission,
  type DomainFormSpec,
  type SimulatedActionStep,
} from '@/lib/formSchema';

interface LiveFormPreviewProps {
  spec: DomainFormSpec;
  targetHost?: string;
}

export default function LiveFormPreview({ spec, targetHost }: LiveFormPreviewProps) {
  const [viewMode, setViewMode] = useState<'preview' | 'public_json'>('preview');
  const [values, setValues] = useState<Record<string, unknown>>({});
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [submissionTrace, setSubmissionTrace] = useState<{
    message: string;
    redirect?: string;
    steps: SimulatedActionStep[];
    values: Record<string, string | number | boolean>;
  } | null>(null);

  const publicProjection = useMemo(() => extractPublicProjection(spec), [spec]);

  const isDark = spec.public.ui?.theme === 'dark';
  const isTwoCol = spec.public.ui?.layout === 'two_column';
  const accentColor = spec.public.ui?.accent_color || '#2563eb';

  function setValue(name: string, nextValue: unknown) {
    setValues((prev) => ({ ...prev, [name]: nextValue }));
    setFieldErrors((prev) => {
      if (!prev[name]) return prev;
      const copy = { ...prev };
      delete copy[name];
      return copy;
    });
  }

  function handleReset() {
    setValues({});
    setFieldErrors({});
    setSubmissionTrace(null);
  }

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const result = validateFormSubmission(spec, values);
    if (!result.ok) {
      setFieldErrors(result.errors);
      setSubmissionTrace(null);
      return;
    }

    setFieldErrors({});
    const steps = simulateBackendExecution(spec, result.values, targetHost || 'example.com');
    setSubmissionTrace({
      message:
        spec.private.response?.success_message ||
        'Thank you! Your submission has been received.',
      redirect:
        spec.private.response?.mode === 'redirect'
          ? spec.private.response.success_redirect
          : undefined,
      steps,
      values: result.values,
    });
  }

  return (
    <div className="bg-white border border-slate-200 rounded-xl overflow-hidden flex flex-col">
      {/* Preview Header */}
      <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between gap-2 bg-slate-50/80">
        <div className="flex items-center gap-1 bg-white border border-slate-200 rounded-lg p-0.5">
          <button
            type="button"
            onClick={() => setViewMode('preview')}
            className={`px-2.5 py-1 rounded-md text-xs font-medium transition-colors inline-flex items-center gap-1.5 ${
              viewMode === 'preview'
                ? 'bg-slate-900 text-white'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Eye className="w-3.5 h-3.5" />
            <span>Live Preview</span>
          </button>
          <button
            type="button"
            onClick={() => setViewMode('public_json')}
            className={`px-2.5 py-1 rounded-md text-xs font-medium transition-colors inline-flex items-center gap-1.5 ${
              viewMode === 'public_json'
                ? 'bg-slate-900 text-white'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Lock className="w-3.5 h-3.5" />
            <span>Public JSON</span>
          </button>
        </div>

        <button
          type="button"
          onClick={handleReset}
          className="text-xs font-medium text-slate-500 hover:text-slate-800 inline-flex items-center gap-1"
        >
          <RotateCcw className="w-3.5 h-3.5" />
          <span>Reset</span>
        </button>
      </div>

      {viewMode === 'public_json' ? (
        <div className="p-4 space-y-2.5">
          <p className="text-xs text-slate-600 leading-relaxed">
            Exact payload returned by{' '}
            <code className="font-mono text-slate-900">GET /_forms/{spec.id}.json</code>. Notice
            that all backend actions, aliases, and rate limits are stripped before reaching the
            browser.
          </p>
          <pre className="p-3.5 bg-slate-950 text-slate-100 rounded-lg text-[11px] font-mono overflow-x-auto max-h-[520px] leading-relaxed">
            {JSON.stringify(publicProjection, null, 2)}
          </pre>
        </div>
      ) : (
        <div className="p-5 space-y-4">
          {/* Simulated Light-DOM Component Frame */}
          <div
            className={`rounded-xl border p-5 transition-colors ${
              isDark
                ? 'bg-slate-900 border-slate-800 text-slate-100'
                : 'bg-white border-slate-200 text-slate-900'
            }`}
          >
            <div className="mb-4">
              <h2 className="font-display text-lg font-semibold tracking-tight">
                {spec.public.title || 'Untitled Form'}
              </h2>
              {spec.public.description && (
                <p
                  className={`text-sm mt-1 leading-relaxed ${
                    isDark ? 'text-slate-400' : 'text-slate-600'
                  }`}
                >
                  {spec.public.description}
                </p>
              )}
            </div>

            <form onSubmit={handleSubmit} noValidate className="space-y-4">
              <div
                className={
                  isTwoCol ? 'grid grid-cols-1 sm:grid-cols-2 gap-3.5' : 'space-y-3.5'
                }
              >
                {spec.public.fields.map((field) => {
                  if (field.type === 'hidden') return null;
                  if (!evaluateCondition(field.visible_when, values)) return null;

                  const colSpanClass =
                    isTwoCol && field.width !== 'half' ? 'sm:col-span-2' : '';
                  const err = fieldErrors[field.name];
                  const val = values[field.name];
                  const inputBase = `w-full px-3 py-2 text-sm rounded-lg border focus:outline-none transition-colors ${
                    isDark
                      ? 'bg-slate-800 border-slate-700 text-slate-100 placeholder:text-slate-500'
                      : 'bg-white border-slate-300 text-slate-900 placeholder:text-slate-400'
                  } ${err ? 'border-rose-500' : 'focus:border-blue-600'}`;

                  return (
                    <div key={field.name} className={colSpanClass}>
                      {field.type === 'checkbox' ? (
                        <label className="flex items-start gap-2.5 text-sm cursor-pointer">
                          <input
                            type="checkbox"
                            name={field.name}
                            checked={Boolean(val)}
                            onChange={(e) => setValue(field.name, e.target.checked)}
                            className="mt-1 rounded border-slate-300"
                            style={{ accentColor }}
                          />
                          <span>
                            {field.label}
                            {field.required && <span className="text-rose-500 ml-1">*</span>}
                          </span>
                        </label>
                      ) : (
                        <>
                          <label
                            htmlFor={`preview-${field.name}`}
                            className={`block text-xs font-medium mb-1.5 ${
                              isDark ? 'text-slate-200' : 'text-slate-700'
                            }`}
                          >
                            {field.label}
                            {field.required && <span className="text-rose-500 ml-1">*</span>}
                          </label>

                          {field.type === 'textarea' ? (
                            <textarea
                              id={`preview-${field.name}`}
                              name={field.name}
                              rows={field.rows || 4}
                              placeholder={field.placeholder}
                              value={String(val ?? '')}
                              onChange={(e) => setValue(field.name, e.target.value)}
                              className={inputBase}
                            />
                          ) : field.type === 'select' ? (
                            <select
                              id={`preview-${field.name}`}
                              name={field.name}
                              value={String(val ?? '')}
                              onChange={(e) => setValue(field.name, e.target.value)}
                              className={inputBase}
                            >
                              <option value="">Select an option...</option>
                              {(field.options || []).map((opt) => (
                                <option key={opt.value} value={opt.value}>
                                  {opt.label}
                                </option>
                              ))}
                            </select>
                          ) : field.type === 'radio' ? (
                            <div className="space-y-1.5 pt-0.5">
                              {(field.options || []).map((opt) => (
                                <label
                                  key={opt.value}
                                  className="flex items-center gap-2 text-sm cursor-pointer"
                                >
                                  <input
                                    type="radio"
                                    name={`preview-${field.name}`}
                                    value={opt.value}
                                    checked={String(val ?? '') === opt.value}
                                    onChange={(e) => setValue(field.name, e.target.value)}
                                    style={{ accentColor }}
                                  />
                                  <span>{opt.label}</span>
                                </label>
                              ))}
                            </div>
                          ) : (
                            <input
                              id={`preview-${field.name}`}
                              name={field.name}
                              type={field.type}
                              placeholder={field.placeholder}
                              value={String(val ?? '')}
                              onChange={(e) => setValue(field.name, e.target.value)}
                              className={inputBase}
                            />
                          )}
                        </>
                      )}

                      {field.help_text && !err && (
                        <p
                          className={`text-xs mt-1 ${
                            isDark ? 'text-slate-400' : 'text-slate-500'
                          }`}
                        >
                          {field.help_text}
                        </p>
                      )}
                      {err && (
                        <p role="alert" className="text-xs text-rose-600 mt-1 font-medium">
                          {err}
                        </p>
                      )}
                    </div>
                  );
                })}
              </div>

              <div className="pt-1 flex items-center justify-between gap-3">
                <button
                  type="submit"
                  className="px-4 py-2.5 text-sm font-medium text-white rounded-lg transition-opacity hover:opacity-90"
                  style={{ backgroundColor: accentColor }}
                >
                  {spec.public.submit_label || 'Submit'}
                </button>
                <span
                  className={`text-[11px] font-mono ${
                    isDark ? 'text-slate-400' : 'text-slate-400'
                  }`}
                >
                  POST /_forms/{spec.id}/submit
                </span>
              </div>
            </form>
          </div>

          {/* Simulated Backend Execution Trace */}
          {submissionTrace && (
            <div
              role="status"
              className="p-4 bg-emerald-50/70 border border-emerald-200 rounded-xl space-y-3"
            >
              <div className="flex items-start gap-2 text-emerald-900">
                <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                <div className="text-xs space-y-0.5">
                  <div className="font-semibold">Simulated PHP Backend Execution Passed</div>
                  <div className="text-emerald-800">{submissionTrace.message}</div>
                  {submissionTrace.redirect && (
                    <div className="font-mono text-[11px] text-emerald-700">
                      Would redirect browser to: {submissionTrace.redirect}
                    </div>
                  )}
                </div>
              </div>

              <div className="space-y-1.5 pt-2 border-t border-emerald-200/80">
                {submissionTrace.steps.map((step, i) => (
                  <div
                    key={`${step.action}-${i}`}
                    className="flex items-start gap-2 text-xs text-slate-700 bg-white border border-emerald-200/70 rounded-lg px-3 py-2"
                  >
                    <Terminal className="w-3.5 h-3.5 text-emerald-600 shrink-0 mt-0.5" />
                    <div className="min-w-0">
                      <div className="font-medium text-slate-900">{step.summary}</div>
                      {step.detail && (
                        <div className="text-[11px] font-mono text-slate-500 truncate">
                          {step.detail}
                        </div>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
