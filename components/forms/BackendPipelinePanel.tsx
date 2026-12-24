'use client';

import React from 'react';
import {
  Database,
  Mail,
  Plus,
  ShieldCheck,
  Trash2,
  Webhook,
} from 'lucide-react';
import {
  isSafeRelativeRedirect,
  type FormAction,
  type FormFieldSpec,
  type FormPrivateSpec,
} from '@/lib/formSchema';

interface BackendPipelinePanelProps {
  formId: string;
  fields: FormFieldSpec[];
  privateSpec: FormPrivateSpec;
  emailAliases?: string[];
  webhookAliases?: string[];
  onChange: (next: FormPrivateSpec) => void;
}

export default function BackendPipelinePanel({
  formId,
  fields,
  privateSpec,
  emailAliases = [],
  webhookAliases = [],
  onChange,
}: BackendPipelinePanelProps) {
  const emailCandidateFields = fields.filter((f) => f.type === 'email' || f.type === 'text');
  const rateLimit = privateSpec.rate_limit ?? { max_requests: 5, window_sec: 300 };
  const antiSpam = privateSpec.anti_spam ?? {
    honeypot: true,
    require_token: true,
    min_submit_sec: 2,
  };
  const response = privateSpec.response ?? {
    mode: 'json',
    success_message: 'Thank you! Your submission has been received.',
    success_redirect: '',
  };

  function updateActions(actions: FormAction[]) {
    onChange({ ...privateSpec, actions });
  }

  function addAction(type: FormAction['type']) {
    if (privateSpec.actions.length >= 10) return;
    let created: FormAction;
    if (type === 'save_db') {
      created = { type: 'save_db', collection: formId || 'submissions' };
    } else if (type === 'send_email') {
      created = {
        type: 'send_email',
        to_alias: emailAliases[0] || 'sales',
        subject_template: `[{{host}}] New ${formId || 'form'} submission`,
        reply_to_field: emailCandidateFields.find((f) => f.type === 'email')?.name || '',
      };
    } else {
      created = {
        type: 'webhook',
        webhook_alias: webhookAliases[0] || 'crm_leads',
        include_meta: true,
      };
    }
    updateActions([...privateSpec.actions, created]);
  }

  function updateAction(index: number, nextAction: FormAction) {
    updateActions(privateSpec.actions.map((a, i) => (i === index ? nextAction : a)));
  }

  function removeAction(index: number) {
    if (privateSpec.actions.length <= 1) return;
    updateActions(privateSpec.actions.filter((_, i) => i !== index));
  }

  const redirectInvalid =
    response.mode === 'redirect' &&
    (!response.success_redirect || !isSafeRelativeRedirect(response.success_redirect));

  return (
    <div className="space-y-6">
      {/* Alias security architecture notice */}
      <div className="flex items-start gap-2.5 p-3.5 bg-slate-50 border border-slate-200 rounded-xl text-xs text-slate-600">
        <ShieldCheck className="w-4 h-4 text-blue-600 shrink-0 mt-0.5" />
        <p className="leading-relaxed">
          Everything in <code className="font-mono text-slate-900">private</code> executes only on
          the PHP host and is stripped from{' '}
          <code className="font-mono text-slate-900">/_forms/{formId}.json</code>. Email recipients
          and webhook URLs must use server-configured aliases (never raw addresses or secrets).
        </p>
      </div>

      {/* Actions Pipeline */}
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-600">
            Backend Actions ({privateSpec.actions.length}/10)
          </h3>
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => addAction('save_db')}
              className="h-8 px-2.5 bg-white hover:bg-slate-50 border border-slate-300 text-slate-700 text-xs font-medium rounded-lg inline-flex items-center gap-1.5"
            >
              <Plus className="w-3.5 h-3.5 text-slate-500" />
              <span>Save SQLite</span>
            </button>
            <button
              type="button"
              onClick={() => addAction('send_email')}
              className="h-8 px-2.5 bg-white hover:bg-slate-50 border border-slate-300 text-slate-700 text-xs font-medium rounded-lg inline-flex items-center gap-1.5"
            >
              <Plus className="w-3.5 h-3.5 text-slate-500" />
              <span>Send Email</span>
            </button>
            <button
              type="button"
              onClick={() => addAction('webhook')}
              className="h-8 px-2.5 bg-white hover:bg-slate-50 border border-slate-300 text-slate-700 text-xs font-medium rounded-lg inline-flex items-center gap-1.5"
            >
              <Plus className="w-3.5 h-3.5 text-slate-500" />
              <span>Webhook</span>
            </button>
          </div>
        </div>

        <div className="space-y-2.5">
          {privateSpec.actions.map((action, idx) => (
            <div
              key={`${action.type}-${idx}`}
              className="p-3.5 bg-white border border-slate-200 rounded-xl space-y-3"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs font-semibold text-slate-900">
                  {action.type === 'save_db' && <Database className="w-4 h-4 text-blue-600" />}
                  {action.type === 'send_email' && <Mail className="w-4 h-4 text-blue-600" />}
                  {action.type === 'webhook' && <Webhook className="w-4 h-4 text-blue-600" />}
                  <span>
                    Step {idx + 1}:{' '}
                    {action.type === 'save_db'
                      ? 'Save to per-domain SQLite'
                      : action.type === 'send_email'
                        ? 'Send Email via MailService'
                        : 'Signed Outbound Webhook'}
                  </span>
                </div>
                <button
                  type="button"
                  disabled={privateSpec.actions.length <= 1}
                  onClick={() => removeAction(idx)}
                  aria-label={`Remove action ${idx + 1}`}
                  className="p-1 text-slate-400 hover:text-rose-600 disabled:opacity-30"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>

              {action.type === 'save_db' && (
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Collection name
                  </label>
                  <input
                    type="text"
                    value={action.collection || ''}
                    onChange={(e) =>
                      updateAction(idx, {
                        type: 'save_db',
                        collection: e.target.value.toLowerCase().replace(/[^a-z0-9_-]/g, ''),
                      })
                    }
                    placeholder={formId || 'contact'}
                    className="w-full sm:w-64 h-9 px-2.5 text-sm font-mono bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-blue-600"
                  />
                </div>
              )}

              {action.type === 'send_email' && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Recipient alias (to_alias)
                    </label>
                    <input
                      type="text"
                      list={`email-aliases-${idx}`}
                      value={action.to_alias}
                      onChange={(e) =>
                        updateAction(idx, {
                          ...action,
                          to_alias: e.target.value.toLowerCase().replace(/[^a-z0-9_-]/g, ''),
                        })
                      }
                      placeholder="sales"
                      className="w-full h-9 px-2.5 text-sm font-mono bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-blue-600"
                    />
                    {emailAliases.length > 0 && (
                      <datalist id={`email-aliases-${idx}`}>
                        {emailAliases.map((a) => (
                          <option key={a} value={a} />
                        ))}
                      </datalist>
                    )}
                    <p className="text-[11px] text-slate-500 mt-1">
                      Mapped in PHP <code className="font-mono">forms.email_aliases</code>.
                    </p>
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Reply-To field (optional)
                    </label>
                    <select
                      value={action.reply_to_field || ''}
                      onChange={(e) =>
                        updateAction(idx, {
                          ...action,
                          reply_to_field: e.target.value || undefined,
                        })
                      }
                      className="w-full h-9 px-2.5 text-sm font-mono bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-blue-600"
                    >
                      <option value="">None</option>
                      {emailCandidateFields.map((f) => (
                        <option key={f.name} value={f.name}>
                          {f.name} ({f.label})
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="sm:col-span-2">
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Subject template
                    </label>
                    <input
                      type="text"
                      value={action.subject_template || ''}
                      onChange={(e) =>
                        updateAction(idx, {
                          ...action,
                          subject_template: e.target.value.replace(/[\r\n]/g, ''),
                        })
                      }
                      placeholder="[{{host}}] New submission from {{full_name}}"
                      className="w-full h-9 px-2.5 text-sm font-mono bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-blue-600"
                    />
                  </div>
                </div>
              )}

              {action.type === 'webhook' && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-end">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Webhook alias (webhook_alias)
                    </label>
                    <input
                      type="text"
                      list={`webhook-aliases-${idx}`}
                      value={action.webhook_alias}
                      onChange={(e) =>
                        updateAction(idx, {
                          ...action,
                          webhook_alias: e.target.value.toLowerCase().replace(/[^a-z0-9_-]/g, ''),
                        })
                      }
                      placeholder="crm_leads"
                      className="w-full h-9 px-2.5 text-sm font-mono bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-blue-600"
                    />
                    {webhookAliases.length > 0 && (
                      <datalist id={`webhook-aliases-${idx}`}>
                        {webhookAliases.map((a) => (
                          <option key={a} value={a} />
                        ))}
                      </datalist>
                    )}
                    <p className="text-[11px] text-slate-500 mt-1">
                      Mapped in PHP <code className="font-mono">forms.webhook_aliases</code>.
                    </p>
                  </div>

                  <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-800 h-9 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={action.include_meta !== false}
                      onChange={(e) =>
                        updateAction(idx, {
                          ...action,
                          include_meta: e.target.checked,
                        })
                      }
                      className="rounded border-slate-300 text-blue-600 focus:ring-blue-600"
                    />
                    <span>Include host & timestamp metadata</span>
                  </label>
                </div>
              )}
            </div>
          ))}
        </div>
      </div>

      {/* Anti-spam & Rate Limiting */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-4 border-t border-slate-200">
        <div className="p-4 bg-white border border-slate-200 rounded-xl space-y-3">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-600">
            Anti-Spam Protection
          </h3>
          <label className="flex items-center gap-2 text-xs font-medium text-slate-800 cursor-pointer">
            <input
              type="checkbox"
              checked={antiSpam.honeypot !== false}
              onChange={(e) =>
                onChange({
                  ...privateSpec,
                  anti_spam: { ...antiSpam, honeypot: e.target.checked },
                })
              }
              className="rounded border-slate-300 text-blue-600 focus:ring-blue-600"
            />
            <span>Hidden honeypot field</span>
          </label>
          <label className="flex items-center gap-2 text-xs font-medium text-slate-800 cursor-pointer">
            <input
              type="checkbox"
              checked={antiSpam.require_token !== false}
              onChange={(e) =>
                onChange({
                  ...privateSpec,
                  anti_spam: { ...antiSpam, require_token: e.target.checked },
                })
              }
              className="rounded border-slate-300 text-blue-600 focus:ring-blue-600"
            />
            <span>Signed short-lived submission token</span>
          </label>
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Minimum fill time (seconds)
            </label>
            <input
              type="number"
              min={0}
              max={30}
              value={antiSpam.min_submit_sec ?? 2}
              onChange={(e) =>
                onChange({
                  ...privateSpec,
                  anti_spam: {
                    ...antiSpam,
                    min_submit_sec: Math.max(0, Math.min(30, Number(e.target.value) || 0)),
                  },
                })
              }
              className="w-28 h-9 px-2.5 text-sm bg-white border border-slate-300 rounded-lg tabular-nums"
            />
          </div>
        </div>

        <div className="p-4 bg-white border border-slate-200 rounded-xl space-y-3">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-600">
            Sliding-Window Rate Limit
          </h3>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Max requests
              </label>
              <input
                type="number"
                min={1}
                max={120}
                value={rateLimit.max_requests ?? 5}
                onChange={(e) =>
                  onChange({
                    ...privateSpec,
                    rate_limit: {
                      ...rateLimit,
                      max_requests: Math.max(1, Math.min(120, Number(e.target.value) || 1)),
                    },
                  })
                }
                className="w-full h-9 px-2.5 text-sm bg-white border border-slate-300 rounded-lg tabular-nums"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Window (sec)
              </label>
              <input
                type="number"
                min={10}
                max={86400}
                value={rateLimit.window_sec ?? 300}
                onChange={(e) =>
                  onChange({
                    ...privateSpec,
                    rate_limit: {
                      ...rateLimit,
                      window_sec: Math.max(10, Math.min(86400, Number(e.target.value) || 60)),
                    },
                  })
                }
                className="w-full h-9 px-2.5 text-sm bg-white border border-slate-300 rounded-lg tabular-nums"
              />
            </div>
          </div>
          <p className="text-[11px] text-slate-500">
            Enforced per IP hash and form ID inside the domain&apos;s SQLite store.
          </p>
        </div>
      </div>

      {/* Response handling */}
      <div className="p-4 bg-white border border-slate-200 rounded-xl space-y-3">
        <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-600">
          Post-Submission Response
        </h3>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Response mode
            </label>
            <select
              value={response.mode || 'json'}
              onChange={(e) =>
                onChange({
                  ...privateSpec,
                  response: {
                    ...response,
                    mode: e.target.value === 'redirect' ? 'redirect' : 'json',
                  },
                })
              }
              className="w-full h-9 px-2.5 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-blue-600"
            >
              <option value="json">Inline confirmation message</option>
              <option value="redirect">Same-origin redirect</option>
            </select>
          </div>

          {response.mode === 'redirect' ? (
            <div className="sm:col-span-2">
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Relative redirect path (must start with /)
              </label>
              <input
                type="text"
                value={response.success_redirect || ''}
                onChange={(e) =>
                  onChange({
                    ...privateSpec,
                    response: { ...response, success_redirect: e.target.value },
                  })
                }
                placeholder="/thank-you"
                className={`w-full h-9 px-2.5 text-sm font-mono bg-white border rounded-lg focus:outline-none ${
                  redirectInvalid
                    ? 'border-rose-500 text-rose-700'
                    : 'border-slate-300 focus:border-blue-600'
                }`}
              />
              {redirectInvalid && (
                <p className="text-[11px] text-rose-600 mt-1">
                  Must be a relative path starting with a single &quot;/&quot; (external URLs are blocked).
                </p>
              )}
            </div>
          ) : (
            <div className="sm:col-span-2">
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Success message
              </label>
              <input
                type="text"
                value={response.success_message || ''}
                onChange={(e) =>
                  onChange({
                    ...privateSpec,
                    response: { ...response, success_message: e.target.value },
                  })
                }
                className="w-full h-9 px-2.5 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-blue-600"
              />
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
