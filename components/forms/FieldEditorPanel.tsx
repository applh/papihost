'use client';

import React, { useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Copy,
  GitBranch,
  Plus,
  Trash2,
} from 'lucide-react';
import {
  FORM_CONDITION_OPS,
  FORM_FIELD_TYPES,
  createDefaultField,
  type FormConditionOp,
  type FormFieldSpec,
  type FormFieldType,
} from '@/lib/formSchema';

interface FieldEditorPanelProps {
  fields: FormFieldSpec[];
  onChange: (fields: FormFieldSpec[]) => void;
}

export default function FieldEditorPanel({ fields, onChange }: FieldEditorPanelProps) {
  const [selectedIndex, setSelectedIndex] = useState<number>(0);
  const [newFieldType, setNewFieldType] = useState<FormFieldType>('text');

  const safeIndex = Math.min(selectedIndex, Math.max(0, fields.length - 1));
  const activeField = fields[safeIndex] ?? null;

  function updateField(index: number, patch: Partial<FormFieldSpec>) {
    const next = fields.map((f, i) => (i === index ? { ...f, ...patch } : f));
    onChange(next);
  }

  function handleAddField(typeToAdd: FormFieldType = newFieldType) {
    if (fields.length >= 40) return;
    const created = createDefaultField(
      typeToAdd,
      fields.map((f) => f.name)
    );
    const next = [...fields, created];
    onChange(next);
    setSelectedIndex(next.length - 1);
  }

  function handleDuplicate(index: number) {
    if (fields.length >= 40) return;
    const source = fields[index];
    if (!source) return;
    const existing = new Set(fields.map((f) => f.name));
    let candidate = `${source.name}_copy`;
    let n = 2;
    while (existing.has(candidate)) {
      candidate = `${source.name}_${n}`;
      n += 1;
    }
    const clone: FormFieldSpec = {
      ...source,
      name: candidate,
      label: `${source.label} (Copy)`,
      options: source.options ? source.options.map((o) => ({ ...o })) : undefined,
      visible_when: source.visible_when ? { ...source.visible_when } : undefined,
    };
    const next = [...fields.slice(0, index + 1), clone, ...fields.slice(index + 1)];
    onChange(next);
    setSelectedIndex(index + 1);
  }

  function handleMove(index: number, delta: -1 | 1) {
    const target = index + delta;
    if (target < 0 || target >= fields.length) return;
    const next = [...fields];
    const [moved] = next.splice(index, 1);
    next.splice(target, 0, moved);
    onChange(next);
    setSelectedIndex(target);
  }

  function handleRemove(index: number) {
    if (fields.length <= 1) return;
    const removedName = fields[index]?.name;
    const next = fields
      .filter((_, i) => i !== index)
      .map((f) =>
        f.visible_when && f.visible_when.field === removedName
          ? { ...f, visible_when: undefined }
          : f
      );
    onChange(next);
    setSelectedIndex(Math.max(0, Math.min(safeIndex, next.length - 1)));
  }

  function handleTypeChange(index: number, nextType: FormFieldType) {
    const current = fields[index];
    if (!current) return;
    const patch: Partial<FormFieldSpec> = { type: nextType };
    if ((nextType === 'select' || nextType === 'radio') && (!current.options || current.options.length === 0)) {
      patch.options = [
        { value: 'option_1', label: 'Option 1' },
        { value: 'option_2', label: 'Option 2' },
      ];
    }
    if (nextType !== 'select' && nextType !== 'radio') {
      patch.options = undefined;
    }
    if (nextType === 'textarea' && !current.rows) {
      patch.rows = 4;
    }
    updateField(index, patch);
  }

  const otherFields = activeField
    ? fields.filter((_, i) => i !== safeIndex && fields[i].name.trim() !== '')
    : [];

  return (
    <div className="space-y-4">
      {/* Add field bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-200">
        <div className="text-xs text-slate-500 tabular-nums">
          {fields.length} / 40 fields
        </div>
        <div className="flex items-center gap-2">
          <select
            aria-label="Field type to add"
            value={newFieldType}
            onChange={(e) => setNewFieldType(e.target.value as FormFieldType)}
            className="h-9 px-2.5 text-xs bg-white border border-slate-300 rounded-lg text-slate-800 focus:outline-none focus:border-blue-600"
          >
            {FORM_FIELD_TYPES.map((t) => (
              <option key={t.value} value={t.value}>
                {t.label}
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={() => handleAddField(newFieldType)}
            disabled={fields.length >= 40}
            className="h-9 px-3 bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-xs font-medium rounded-lg transition-colors inline-flex items-center gap-1.5 whitespace-nowrap"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Add field</span>
          </button>
        </div>
      </div>

      {/* Field list + inspector */}
      <div className="grid grid-cols-1 md:grid-cols-12 gap-4">
        {/* Field list */}
        <div className="md:col-span-5 space-y-1.5">
          {fields.map((field, index) => {
            const isSelected = index === safeIndex;
            return (
              <div
                key={`${field.name}-${index}`}
                className={`group rounded-lg border transition-colors ${
                  isSelected
                    ? 'border-blue-600 bg-blue-50/50'
                    : 'border-slate-200 bg-white hover:border-slate-300'
                }`}
              >
                <div className="flex items-center justify-between gap-1.5 px-2.5 py-2">
                  <button
                    type="button"
                    onClick={() => setSelectedIndex(index)}
                    className="flex-1 min-w-0 text-left"
                  >
                    <div className="flex items-center gap-1.5">
                      <span className="text-xs font-medium text-slate-900 truncate">
                        {field.label || field.name || 'Untitled field'}
                      </span>
                      {field.required && (
                        <span className="text-rose-600 text-xs font-semibold" title="Required">
                          *
                        </span>
                      )}
                      {field.visible_when && (
                        <GitBranch
                          className="w-3 h-3 text-blue-600 shrink-0"
                          aria-label="Conditional field"
                        />
                      )}
                    </div>
                    <div className="text-[11px] font-mono text-slate-500 truncate mt-0.5">
                      {field.name} · {field.type}
                      {field.width === 'half' ? ' · 1/2' : ''}
                    </div>
                  </button>

                  <div className="flex items-center shrink-0">
                    <button
                      type="button"
                      onClick={() => handleMove(index, -1)}
                      disabled={index === 0}
                      aria-label={`Move ${field.label} up`}
                      className="p-0.5 text-slate-400 hover:text-slate-700 disabled:opacity-30"
                    >
                      <ArrowUp className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleMove(index, 1)}
                      disabled={index === fields.length - 1}
                      aria-label={`Move ${field.label} down`}
                      className="p-0.5 text-slate-400 hover:text-slate-700 disabled:opacity-30"
                    >
                      <ArrowDown className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDuplicate(index)}
                      aria-label={`Duplicate ${field.label}`}
                      className="p-0.5 text-slate-400 hover:text-slate-700"
                    >
                      <Copy className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleRemove(index)}
                      disabled={fields.length <= 1}
                      aria-label={`Delete ${field.label}`}
                      className="p-0.5 text-slate-400 hover:text-rose-600 disabled:opacity-30"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>

        {/* Selected field inspector */}
        {activeField && (
          <div className="md:col-span-7 bg-slate-50/70 border border-slate-200 rounded-xl p-4 space-y-4">
            <div className="flex items-center justify-between gap-2 pb-2 border-b border-slate-200">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-600">
                Field Properties
              </h3>
              <span className="text-xs font-mono text-slate-500">
                #{safeIndex + 1} · {activeField.name}
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Field label
                </label>
                <input
                  type="text"
                  value={activeField.label}
                  onChange={(e) => updateField(safeIndex, { label: e.target.value })}
                  className="w-full h-9 px-2.5 text-sm bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:border-blue-600"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Field key (name)
                </label>
                <input
                  type="text"
                  value={activeField.name}
                  onChange={(e) =>
                    updateField(safeIndex, {
                      name: e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, ''),
                    })
                  }
                  className="w-full h-9 px-2.5 text-sm font-mono bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:border-blue-600"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Input type
                </label>
                <select
                  value={activeField.type}
                  onChange={(e) => handleTypeChange(safeIndex, e.target.value as FormFieldType)}
                  className="w-full h-9 px-2.5 text-sm bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:border-blue-600"
                >
                  {FORM_FIELD_TYPES.map((t) => (
                    <option key={t.value} value={t.value}>
                      {t.label}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Column width
                </label>
                <select
                  value={activeField.width || 'full'}
                  onChange={(e) =>
                    updateField(safeIndex, {
                      width: e.target.value === 'half' ? 'half' : 'full',
                    })
                  }
                  className="w-full h-9 px-2.5 text-sm bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:border-blue-600"
                >
                  <option value="full">Full width (1/1)</option>
                  <option value="half">Half width (1/2)</option>
                </select>
              </div>
            </div>

            {activeField.type !== 'checkbox' && activeField.type !== 'radio' && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Placeholder
                  </label>
                  <input
                    type="text"
                    value={activeField.placeholder || ''}
                    onChange={(e) =>
                      updateField(safeIndex, { placeholder: e.target.value || undefined })
                    }
                    className="w-full h-9 px-2.5 text-sm bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:border-blue-600"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Help text
                  </label>
                  <input
                    type="text"
                    value={activeField.help_text || ''}
                    onChange={(e) =>
                      updateField(safeIndex, { help_text: e.target.value || undefined })
                    }
                    className="w-full h-9 px-2.5 text-sm bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:border-blue-600"
                  />
                </div>
              </div>
            )}

            {/* Constraints */}
            <div className="space-y-3 pt-1">
              <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-800 cursor-pointer">
                <input
                  type="checkbox"
                  checked={Boolean(activeField.required)}
                  onChange={(e) => updateField(safeIndex, { required: e.target.checked })}
                  className="rounded border-slate-300 text-blue-600 focus:ring-blue-600"
                />
                <span>Required field</span>
              </label>

              {activeField.type === 'textarea' && (
                <div className="grid grid-cols-3 gap-2.5">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">Rows</label>
                    <input
                      type="number"
                      min={2}
                      max={20}
                      value={activeField.rows ?? 4}
                      onChange={(e) =>
                        updateField(safeIndex, {
                          rows: Math.max(2, Math.min(20, Number(e.target.value) || 4)),
                        })
                      }
                      className="w-full h-8 px-2 text-xs bg-white border border-slate-300 rounded-md tabular-nums"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">Min len</label>
                    <input
                      type="number"
                      min={0}
                      max={10000}
                      value={activeField.min_length ?? ''}
                      onChange={(e) =>
                        updateField(safeIndex, {
                          min_length: e.target.value === '' ? undefined : Number(e.target.value),
                        })
                      }
                      className="w-full h-8 px-2 text-xs bg-white border border-slate-300 rounded-md tabular-nums"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">Max len</label>
                    <input
                      type="number"
                      min={1}
                      max={10000}
                      value={activeField.max_length ?? ''}
                      onChange={(e) =>
                        updateField(safeIndex, {
                          max_length: e.target.value === '' ? undefined : Number(e.target.value),
                        })
                      }
                      className="w-full h-8 px-2 text-xs bg-white border border-slate-300 rounded-md tabular-nums"
                    />
                  </div>
                </div>
              )}

              {(activeField.type === 'text' || activeField.type === 'tel') && (
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Min length
                    </label>
                    <input
                      type="number"
                      min={0}
                      max={10000}
                      value={activeField.min_length ?? ''}
                      onChange={(e) =>
                        updateField(safeIndex, {
                          min_length: e.target.value === '' ? undefined : Number(e.target.value),
                        })
                      }
                      className="w-full h-8 px-2 text-xs bg-white border border-slate-300 rounded-md tabular-nums"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Max length
                    </label>
                    <input
                      type="number"
                      min={1}
                      max={10000}
                      value={activeField.max_length ?? ''}
                      onChange={(e) =>
                        updateField(safeIndex, {
                          max_length: e.target.value === '' ? undefined : Number(e.target.value),
                        })
                      }
                      className="w-full h-8 px-2 text-xs bg-white border border-slate-300 rounded-md tabular-nums"
                    />
                  </div>
                </div>
              )}

              {activeField.type === 'number' && (
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">Min</label>
                    <input
                      type="number"
                      value={activeField.min ?? ''}
                      onChange={(e) =>
                        updateField(safeIndex, {
                          min: e.target.value === '' ? undefined : Number(e.target.value),
                        })
                      }
                      className="w-full h-8 px-2 text-xs bg-white border border-slate-300 rounded-md tabular-nums"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">Max</label>
                    <input
                      type="number"
                      value={activeField.max ?? ''}
                      onChange={(e) =>
                        updateField(safeIndex, {
                          max: e.target.value === '' ? undefined : Number(e.target.value),
                        })
                      }
                      className="w-full h-8 px-2 text-xs bg-white border border-slate-300 rounded-md tabular-nums"
                    />
                  </div>
                </div>
              )}

              {activeField.type === 'hidden' && (
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Default value
                  </label>
                  <input
                    type="text"
                    value={String(activeField.default_value ?? '')}
                    onChange={(e) => updateField(safeIndex, { default_value: e.target.value })}
                    className="w-full h-8 px-2 text-xs font-mono bg-white border border-slate-300 rounded-md"
                  />
                </div>
              )}
            </div>

            {/* Options editor for select / radio */}
            {(activeField.type === 'select' || activeField.type === 'radio') && (
              <div className="pt-3 border-t border-slate-200 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-slate-700">Choices</span>
                  <button
                    type="button"
                    onClick={() => {
                      const opts = activeField.options ? [...activeField.options] : [];
                      const idx = opts.length + 1;
                      opts.push({ value: `option_${idx}`, label: `Option ${idx}` });
                      updateField(safeIndex, { options: opts });
                    }}
                    className="text-xs font-medium text-blue-600 hover:text-blue-700 inline-flex items-center gap-1"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Add option</span>
                  </button>
                </div>

                <div className="space-y-1.5">
                  {(activeField.options || []).map((opt, optIdx) => (
                    <div key={optIdx} className="grid grid-cols-12 gap-2 items-center">
                      <input
                        type="text"
                        aria-label={`Option ${optIdx + 1} value`}
                        placeholder="value"
                        value={opt.value}
                        onChange={(e) => {
                          const opts = [...(activeField.options || [])];
                          opts[optIdx] = { ...opt, value: e.target.value };
                          updateField(safeIndex, { options: opts });
                        }}
                        className="col-span-5 h-8 px-2 text-xs font-mono bg-white border border-slate-300 rounded-md"
                      />
                      <input
                        type="text"
                        aria-label={`Option ${optIdx + 1} label`}
                        placeholder="Display label"
                        value={opt.label}
                        onChange={(e) => {
                          const opts = [...(activeField.options || [])];
                          opts[optIdx] = { ...opt, label: e.target.value };
                          updateField(safeIndex, { options: opts });
                        }}
                        className="col-span-6 h-8 px-2 text-xs bg-white border border-slate-300 rounded-md"
                      />
                      <button
                        type="button"
                        disabled={(activeField.options?.length ?? 0) <= 1}
                        onClick={() => {
                          const opts = (activeField.options || []).filter((_, i) => i !== optIdx);
                          updateField(safeIndex, { options: opts });
                        }}
                        aria-label={`Remove option ${optIdx + 1}`}
                        className="col-span-1 p-1 text-slate-400 hover:text-rose-600 disabled:opacity-30 justify-self-center"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Conditional Visibility (visible_when) */}
            <div className="pt-3 border-t border-slate-200 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-800 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={Boolean(activeField.visible_when)}
                    disabled={otherFields.length === 0}
                    onChange={(e) => {
                      if (e.target.checked && otherFields.length > 0) {
                        updateField(safeIndex, {
                          visible_when: {
                            field: otherFields[0].name,
                            op: 'eq',
                            value: '',
                          },
                        });
                      } else {
                        updateField(safeIndex, { visible_when: undefined });
                      }
                    }}
                    className="rounded border-slate-300 text-blue-600 focus:ring-blue-600"
                  />
                  <span>Conditional visibility (visible_when)</span>
                </label>
              </div>

              {activeField.visible_when && (
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  <select
                    aria-label="Condition target field"
                    value={activeField.visible_when.field}
                    onChange={(e) =>
                      updateField(safeIndex, {
                        visible_when: {
                          ...activeField.visible_when!,
                          field: e.target.value,
                        },
                      })
                    }
                    className="h-8 px-2 text-xs font-mono bg-white border border-slate-300 rounded-md"
                  >
                    {otherFields.map((of) => (
                      <option key={of.name} value={of.name}>
                        {of.name}
                      </option>
                    ))}
                  </select>

                  <select
                    aria-label="Condition operator"
                    value={activeField.visible_when.op}
                    onChange={(e) => {
                      const nextOp = e.target.value as FormConditionOp;
                      updateField(safeIndex, {
                        visible_when: {
                          field: activeField.visible_when!.field,
                          op: nextOp,
                          value:
                            nextOp === 'empty' || nextOp === 'not_empty'
                              ? undefined
                              : nextOp === 'in'
                                ? Array.isArray(activeField.visible_when!.value)
                                  ? activeField.visible_when!.value
                                  : [String(activeField.visible_when!.value ?? '')]
                                : String(activeField.visible_when!.value ?? ''),
                        },
                      });
                    }}
                    className="h-8 px-2 text-xs bg-white border border-slate-300 rounded-md"
                  >
                    {FORM_CONDITION_OPS.map((op) => (
                      <option key={op.value} value={op.value}>
                        {op.label}
                      </option>
                    ))}
                  </select>

                  {activeField.visible_when.op !== 'empty' &&
                    activeField.visible_when.op !== 'not_empty' && (
                      <input
                        type="text"
                        aria-label="Condition match value"
                        placeholder={
                          activeField.visible_when.op === 'in' ? 'val1, val2' : 'match value'
                        }
                        value={
                          Array.isArray(activeField.visible_when.value)
                            ? activeField.visible_when.value.join(', ')
                            : String(activeField.visible_when.value ?? '')
                        }
                        onChange={(e) => {
                          const rawVal = e.target.value;
                          const nextVal =
                            activeField.visible_when!.op === 'in'
                              ? rawVal
                                  .split(',')
                                  .map((s) => s.trim())
                                  .filter(Boolean)
                              : rawVal === 'true'
                                ? true
                                : rawVal === 'false'
                                  ? false
                                  : rawVal;
                          updateField(safeIndex, {
                            visible_when: {
                              ...activeField.visible_when!,
                              value: nextVal,
                            },
                          });
                        }}
                        className="h-8 px-2 text-xs font-mono bg-white border border-slate-300 rounded-md"
                      />
                    )}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
