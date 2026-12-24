export type FormFieldType =
  | 'text'
  | 'email'
  | 'textarea'
  | 'number'
  | 'tel'
  | 'url'
  | 'select'
  | 'radio'
  | 'checkbox'
  | 'date'
  | 'hidden';

export type FormConditionOp = 'eq' | 'neq' | 'in' | 'not_empty' | 'empty';

export interface FormCondition {
  field: string;
  op: FormConditionOp;
  value?: string | number | boolean | string[];
}

export interface FormFieldOption {
  value: string;
  label: string;
}

export interface FormFieldSpec {
  name: string;
  type: FormFieldType;
  label: string;
  placeholder?: string;
  help_text?: string;
  default_value?: string | number | boolean;
  required?: boolean;
  min_length?: number;
  max_length?: number;
  min?: number;
  max?: number;
  rows?: number;
  pattern?: string;
  width?: 'full' | 'half';
  options?: FormFieldOption[];
  visible_when?: FormCondition;
}

export interface FormUiSpec {
  layout?: 'stacked' | 'two_column';
  theme?: 'inherit' | 'light' | 'dark';
  accent_color?: string;
}

export interface FormPublicSpec {
  title: string;
  description?: string;
  submit_label?: string;
  ui?: FormUiSpec;
  fields: FormFieldSpec[];
}

export interface FormActionSaveDb {
  type: 'save_db';
  collection?: string;
}

export interface FormActionSendEmail {
  type: 'send_email';
  to_alias: string;
  subject_template?: string;
  reply_to_field?: string;
}

export interface FormActionWebhook {
  type: 'webhook';
  webhook_alias: string;
  include_meta?: boolean;
}

export type FormAction = FormActionSaveDb | FormActionSendEmail | FormActionWebhook;

export interface FormRateLimitSpec {
  max_requests?: number;
  window_sec?: number;
}

export interface FormAntiSpamSpec {
  honeypot?: boolean;
  require_token?: boolean;
  min_submit_sec?: number;
}

export interface FormResponseSpec {
  mode?: 'json' | 'redirect';
  success_message?: string;
  success_redirect?: string;
}

export interface FormPrivateSpec {
  rate_limit?: FormRateLimitSpec;
  anti_spam?: FormAntiSpamSpec;
  actions: FormAction[];
  response?: FormResponseSpec;
}

export interface DomainFormSpec {
  schema_version: '1.0';
  id: string;
  public: FormPublicSpec;
  private: FormPrivateSpec;
}

export interface PublicFormProjection {
  schema_version: '1.0';
  id: string;
  public: FormPublicSpec;
  anti_spam: {
    honeypot: boolean;
    require_token: boolean;
  };
}

export interface FormValidationResult {
  ok: boolean;
  errors: string[];
  normalized?: DomainFormSpec;
}

export interface SubmissionValidationResult {
  ok: boolean;
  errors: Record<string, string>;
  values: Record<string, string | number | boolean>;
}

export interface SimulatedActionStep {
  action: FormAction['type'];
  status: 'ok' | 'skipped';
  summary: string;
  detail?: string;
}

export interface DomainFormSummary {
  id: string;
  title: string;
  source: 'override' | 'zip_site' | 'proxy_sync';
  has_override?: boolean;
  fields_count: number;
  actions: string[];
  submissions_count?: number;
  updated_at?: string | null;
  spec_path?: string;
}

export interface SubmissionActionResult {
  type: 'save_db' | 'send_email' | 'webhook' | string;
  status: 'ok' | 'skipped' | 'failed' | 'blocked' | string;
  collection?: string;
  submission_id?: string;
  to_alias?: string;
  webhook_alias?: string;
  mail_id?: string | null;
  http_status?: number;
  error?: string | null;
}

export interface DomainFormSubmission {
  id: number | string;
  form_id: string;
  collection: string;
  payload: Record<string, unknown>;
  values?: Record<string, unknown>;
  meta?: Record<string, unknown>;
  action_results?: SubmissionActionResult[];
  actions?: SubmissionActionResult[];
  ip_hash?: string;
  created_at: string;
}

export interface FormCapabilities {
  enabled: boolean;
  builder_enabled: boolean;
  builder_path: string;
  schema_version: string;
  email_aliases: string[];
  webhook_aliases: string[];
  max_fields: number;
  max_actions: number;
}

export const FORM_FIELD_TYPES: ReadonlyArray<{
  value: FormFieldType;
  label: string;
}> = [
  { value: 'text', label: 'Text' },
  { value: 'email', label: 'Email' },
  { value: 'textarea', label: 'Textarea' },
  { value: 'select', label: 'Select' },
  { value: 'radio', label: 'Radio group' },
  { value: 'checkbox', label: 'Checkbox' },
  { value: 'number', label: 'Number' },
  { value: 'tel', label: 'Phone' },
  { value: 'url', label: 'URL' },
  { value: 'date', label: 'Date' },
  { value: 'hidden', label: 'Hidden' },
];

export const FORM_CONDITION_OPS: ReadonlyArray<{
  value: FormConditionOp;
  label: string;
}> = [
  { value: 'eq', label: 'equals' },
  { value: 'neq', label: 'does not equal' },
  { value: 'in', label: 'is one of (comma list)' },
  { value: 'not_empty', label: 'is filled' },
  { value: 'empty', label: 'is empty' },
];

const FORM_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const FIELD_NAME_RE = /^[a-z][a-z0-9_]{0,63}$/;
const ALIAS_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const RELATIVE_REDIRECT_RE = /^\/[a-zA-Z0-9._~/?#&=%-]{0,255}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const ALLOWED_FIELD_TYPES = new Set<string>(FORM_FIELD_TYPES.map((t) => t.value));
const ALLOWED_COND_OPS = new Set<string>(FORM_CONDITION_OPS.map((o) => o.value));

const ALLOWED_TOP_KEYS = new Set(['schema_version', 'id', 'public', 'private']);
const ALLOWED_PUBLIC_KEYS = new Set(['title', 'description', 'submit_label', 'ui', 'fields']);
const ALLOWED_UI_KEYS = new Set(['layout', 'theme', 'accent_color']);
const ALLOWED_PRIVATE_KEYS = new Set(['rate_limit', 'anti_spam', 'actions', 'response']);
const ALLOWED_FIELD_KEYS = new Set([
  'name',
  'type',
  'label',
  'placeholder',
  'help_text',
  'default_value',
  'required',
  'min_length',
  'max_length',
  'min',
  'max',
  'rows',
  'pattern',
  'width',
  'options',
  'visible_when',
]);

const FORBIDDEN_RAW_ACTION_KEYS = new Set([
  'to',
  'email',
  'emails',
  'recipient',
  'url',
  'endpoint',
  'webhook_url',
  'secret',
  'api_key',
  'authorization',
  'headers',
  'smtp',
]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export function isSafeRelativeRedirect(path: string): boolean {
  if (path === '') return true;
  if (!path.startsWith('/') || path.startsWith('//') || path.includes('\\')) {
    return false;
  }
  if (/[\r\n\t\s]/.test(path)) {
    return false;
  }
  return RELATIVE_REDIRECT_RE.test(path);
}

export function validateFormSpec(input: unknown): FormValidationResult {
  const errors: string[] = [];

  if (!isPlainObject(input)) {
    return { ok: false, errors: ['Form specification must be a JSON object.'] };
  }

  for (const key of Object.keys(input)) {
    if (!ALLOWED_TOP_KEYS.has(key)) {
      errors.push(`Unexpected top-level property "${key}".`);
    }
  }

  if (input.schema_version !== '1.0') {
    errors.push('schema_version must be "1.0".');
  }

  const id = typeof input.id === 'string' ? input.id.trim() : '';
  if (!id || !FORM_ID_RE.test(id)) {
    errors.push(
      'id must match ^[a-z0-9][a-z0-9_-]{0,63}$ (lowercase letters, digits, underscores, hyphens).'
    );
  }

  // --- Public section ---
  if (!isPlainObject(input.public)) {
    errors.push('public section is required and must be an object.');
  }

  const pubRaw = isPlainObject(input.public) ? input.public : {};
  for (const key of Object.keys(pubRaw)) {
    if (!ALLOWED_PUBLIC_KEYS.has(key)) {
      errors.push(`Unexpected property "public.${key}".`);
    }
  }

  const title = typeof pubRaw.title === 'string' ? pubRaw.title.trim() : '';
  if (!title || title.length > 140) {
    errors.push('public.title is required and must be 1 to 140 characters.');
  }

  const description =
    typeof pubRaw.description === 'string' ? pubRaw.description.trim() : undefined;
  if (description !== undefined && description.length > 600) {
    errors.push('public.description must be at most 600 characters.');
  }

  const submitLabel =
    typeof pubRaw.submit_label === 'string' && pubRaw.submit_label.trim()
      ? pubRaw.submit_label.trim()
      : 'Submit';
  if (submitLabel.length > 60) {
    errors.push('public.submit_label must be at most 60 characters.');
  }

  let normalizedUi: FormUiSpec = {
    layout: 'stacked',
    theme: 'inherit',
    accent_color: '#2563eb',
  };

  if (pubRaw.ui !== undefined) {
    if (!isPlainObject(pubRaw.ui)) {
      errors.push('public.ui must be an object.');
    } else {
      for (const key of Object.keys(pubRaw.ui)) {
        if (!ALLOWED_UI_KEYS.has(key)) {
          errors.push(`Unexpected property "public.ui.${key}".`);
        }
      }
      const layout = pubRaw.ui.layout ?? 'stacked';
      if (layout !== 'stacked' && layout !== 'two_column') {
        errors.push('public.ui.layout must be "stacked" or "two_column".');
      }
      const theme = pubRaw.ui.theme ?? 'inherit';
      if (theme !== 'inherit' && theme !== 'light' && theme !== 'dark') {
        errors.push('public.ui.theme must be "inherit", "light", or "dark".');
      }
      const accent = typeof pubRaw.ui.accent_color === 'string' ? pubRaw.ui.accent_color : '#2563eb';
      if (!HEX_COLOR_RE.test(accent)) {
        errors.push('public.ui.accent_color must be a 6-digit hex color like #2563eb.');
      }
      normalizedUi = {
        layout: layout === 'two_column' ? 'two_column' : 'stacked',
        theme: theme === 'light' || theme === 'dark' ? theme : 'inherit',
        accent_color: HEX_COLOR_RE.test(accent) ? accent : '#2563eb',
      };
    }
  }

  // --- Fields ---
  const normalizedFields: FormFieldSpec[] = [];
  const seenNames = new Set<string>();
  const fieldTypeByName = new Map<string, FormFieldType>();

  if (!Array.isArray(pubRaw.fields) || pubRaw.fields.length < 1 || pubRaw.fields.length > 40) {
    errors.push('public.fields must be an array with 1 to 40 fields.');
  } else {
    pubRaw.fields.forEach((rawField, index) => {
      const prefix = `public.fields[${index}]`;
      if (!isPlainObject(rawField)) {
        errors.push(`${prefix} must be an object.`);
        return;
      }

      for (const key of Object.keys(rawField)) {
        if (!ALLOWED_FIELD_KEYS.has(key)) {
          errors.push(`Unexpected property "${prefix}.${key}".`);
        }
      }

      const name = typeof rawField.name === 'string' ? rawField.name.trim() : '';
      if (!name || !FIELD_NAME_RE.test(name)) {
        errors.push(`${prefix}.name must match ^[a-z][a-z0-9_]{0,63}$.`);
      } else if (seenNames.has(name)) {
        errors.push(`Duplicate field name "${name}".`);
      } else {
        seenNames.add(name);
      }

      const type = typeof rawField.type === 'string' ? rawField.type : '';
      if (!ALLOWED_FIELD_TYPES.has(type)) {
        errors.push(`${prefix}.type "${type}" is not supported.`);
      } else if (name) {
        fieldTypeByName.set(name, type as FormFieldType);
      }

      const label = typeof rawField.label === 'string' ? rawField.label.trim() : '';
      if (!label || label.length > 160) {
        errors.push(`${prefix}.label is required and must be 1 to 160 characters.`);
      }

      const field: FormFieldSpec = {
        name,
        type: (ALLOWED_FIELD_TYPES.has(type) ? type : 'text') as FormFieldType,
        label,
        required: Boolean(rawField.required),
        width: rawField.width === 'half' ? 'half' : 'full',
      };

      if (rawField.width !== undefined && rawField.width !== 'full' && rawField.width !== 'half') {
        errors.push(`${prefix}.width must be "full" or "half".`);
      }

      if (rawField.placeholder !== undefined) {
        if (typeof rawField.placeholder !== 'string' || rawField.placeholder.length > 200) {
          errors.push(`${prefix}.placeholder must be a string up to 200 characters.`);
        } else if (rawField.placeholder) {
          field.placeholder = rawField.placeholder;
        }
      }

      if (rawField.help_text !== undefined) {
        if (typeof rawField.help_text !== 'string' || rawField.help_text.length > 300) {
          errors.push(`${prefix}.help_text must be a string up to 300 characters.`);
        } else if (rawField.help_text) {
          field.help_text = rawField.help_text;
        }
      }

      if (rawField.default_value !== undefined) {
        if (
          typeof rawField.default_value === 'string' ||
          typeof rawField.default_value === 'number' ||
          typeof rawField.default_value === 'boolean'
        ) {
          if (typeof rawField.default_value === 'string' && rawField.default_value.length > 500) {
            errors.push(`${prefix}.default_value must be at most 500 characters.`);
          } else {
            field.default_value = rawField.default_value;
          }
        } else {
          errors.push(`${prefix}.default_value must be a string, number, or boolean.`);
        }
      }

      if (rawField.min_length !== undefined) {
        if (
          typeof rawField.min_length !== 'number' ||
          !Number.isInteger(rawField.min_length) ||
          rawField.min_length < 0 ||
          rawField.min_length > 10000
        ) {
          errors.push(`${prefix}.min_length must be an integer between 0 and 10000.`);
        } else {
          field.min_length = rawField.min_length;
        }
      }

      if (rawField.max_length !== undefined) {
        if (
          typeof rawField.max_length !== 'number' ||
          !Number.isInteger(rawField.max_length) ||
          rawField.max_length < 1 ||
          rawField.max_length > 10000
        ) {
          errors.push(`${prefix}.max_length must be an integer between 1 and 10000.`);
        } else {
          field.max_length = rawField.max_length;
        }
      }

      if (
        field.min_length !== undefined &&
        field.max_length !== undefined &&
        field.min_length > field.max_length
      ) {
        errors.push(`${prefix}.min_length cannot exceed max_length.`);
      }

      if (rawField.min !== undefined) {
        if (typeof rawField.min !== 'number' || Number.isNaN(rawField.min)) {
          errors.push(`${prefix}.min must be a number.`);
        } else {
          field.min = rawField.min;
        }
      }

      if (rawField.max !== undefined) {
        if (typeof rawField.max !== 'number' || Number.isNaN(rawField.max)) {
          errors.push(`${prefix}.max must be a number.`);
        } else {
          field.max = rawField.max;
        }
      }

      if (field.min !== undefined && field.max !== undefined && field.min > field.max) {
        errors.push(`${prefix}.min cannot exceed max.`);
      }

      if (rawField.rows !== undefined) {
        if (
          typeof rawField.rows !== 'number' ||
          !Number.isInteger(rawField.rows) ||
          rawField.rows < 2 ||
          rawField.rows > 20
        ) {
          errors.push(`${prefix}.rows must be an integer between 2 and 20.`);
        } else {
          field.rows = rawField.rows;
        }
      }

      if (rawField.pattern !== undefined) {
        if (typeof rawField.pattern !== 'string' || rawField.pattern.length > 200) {
          errors.push(`${prefix}.pattern must be a string up to 200 characters.`);
        } else if (rawField.pattern) {
          field.pattern = rawField.pattern;
        }
      }

      if (type === 'select' || type === 'radio') {
        if (!Array.isArray(rawField.options) || rawField.options.length < 1 || rawField.options.length > 50) {
          errors.push(`${prefix}.options must contain 1 to 50 choices for "${type}" fields.`);
        } else {
          const optValues = new Set<string>();
          const normalizedOpts: FormFieldOption[] = [];
          rawField.options.forEach((rawOpt, optIdx) => {
            if (!isPlainObject(rawOpt)) {
              errors.push(`${prefix}.options[${optIdx}] must be an object.`);
              return;
            }
            const optVal = typeof rawOpt.value === 'string' ? rawOpt.value.trim() : '';
            const optLabel = typeof rawOpt.label === 'string' ? rawOpt.label.trim() : '';
            if (!optVal || optVal.length > 120) {
              errors.push(`${prefix}.options[${optIdx}].value must be 1 to 120 characters.`);
            } else if (optValues.has(optVal)) {
              errors.push(`${prefix}.options contains duplicate value "${optVal}".`);
            } else {
              optValues.add(optVal);
            }
            if (!optLabel || optLabel.length > 160) {
              errors.push(`${prefix}.options[${optIdx}].label must be 1 to 160 characters.`);
            }
            normalizedOpts.push({ value: optVal, label: optLabel });
          });
          field.options = normalizedOpts;
        }
      }

      if (rawField.visible_when !== undefined) {
        if (!isPlainObject(rawField.visible_when)) {
          errors.push(`${prefix}.visible_when must be an object.`);
        } else {
          const condField =
            typeof rawField.visible_when.field === 'string' ? rawField.visible_when.field.trim() : '';
          const condOp =
            typeof rawField.visible_when.op === 'string' ? rawField.visible_when.op : '';
          if (!condField || !FIELD_NAME_RE.test(condField)) {
            errors.push(`${prefix}.visible_when.field must be a valid field name.`);
          } else if (condField === name) {
            errors.push(`${prefix}.visible_when cannot reference itself ("${name}").`);
          }
          if (!ALLOWED_COND_OPS.has(condOp)) {
            errors.push(`${prefix}.visible_when.op "${condOp}" is invalid.`);
          }
          const cond: FormCondition = {
            field: condField,
            op: (ALLOWED_COND_OPS.has(condOp) ? condOp : 'eq') as FormConditionOp,
          };
          if (condOp === 'eq' || condOp === 'neq') {
            if (rawField.visible_when.value === undefined) {
              errors.push(`${prefix}.visible_when.value is required for "${condOp}".`);
            } else {
              cond.value = rawField.visible_when.value as string | number | boolean;
            }
          } else if (condOp === 'in') {
            if (!Array.isArray(rawField.visible_when.value) || rawField.visible_when.value.length === 0) {
              errors.push(`${prefix}.visible_when.value must be a non-empty array for "in".`);
            } else {
              cond.value = rawField.visible_when.value.map((v) => String(v));
            }
          }
          field.visible_when = cond;
        }
      }

      normalizedFields.push(field);
    });

    // Second pass: ensure visible_when references an existing field
    normalizedFields.forEach((f, idx) => {
      if (f.visible_when && !seenNames.has(f.visible_when.field)) {
        errors.push(
          `public.fields[${idx}].visible_when references unknown field "${f.visible_when.field}".`
        );
      }
    });
  }

  // --- Private section ---
  if (!isPlainObject(input.private)) {
    errors.push('private section is required and must be an object.');
  }

  const privRaw = isPlainObject(input.private) ? input.private : {};
  for (const key of Object.keys(privRaw)) {
    if (!ALLOWED_PRIVATE_KEYS.has(key)) {
      errors.push(`Unexpected property "private.${key}".`);
    }
  }

  const rateLimit: FormRateLimitSpec = { max_requests: 5, window_sec: 300 };
  if (privRaw.rate_limit !== undefined) {
    if (!isPlainObject(privRaw.rate_limit)) {
      errors.push('private.rate_limit must be an object.');
    } else {
      if (privRaw.rate_limit.max_requests !== undefined) {
        const mr = privRaw.rate_limit.max_requests;
        if (typeof mr !== 'number' || !Number.isInteger(mr) || mr < 1 || mr > 120) {
          errors.push('private.rate_limit.max_requests must be an integer between 1 and 120.');
        } else {
          rateLimit.max_requests = mr;
        }
      }
      if (privRaw.rate_limit.window_sec !== undefined) {
        const ws = privRaw.rate_limit.window_sec;
        if (typeof ws !== 'number' || !Number.isInteger(ws) || ws < 10 || ws > 86400) {
          errors.push('private.rate_limit.window_sec must be an integer between 10 and 86400.');
        } else {
          rateLimit.window_sec = ws;
        }
      }
    }
  }

  const antiSpam: FormAntiSpamSpec = {
    honeypot: true,
    require_token: true,
    min_submit_sec: 2,
  };
  if (privRaw.anti_spam !== undefined) {
    if (!isPlainObject(privRaw.anti_spam)) {
      errors.push('private.anti_spam must be an object.');
    } else {
      if (privRaw.anti_spam.honeypot !== undefined) {
        antiSpam.honeypot = Boolean(privRaw.anti_spam.honeypot);
      }
      if (privRaw.anti_spam.require_token !== undefined) {
        antiSpam.require_token = Boolean(privRaw.anti_spam.require_token);
      }
      if (privRaw.anti_spam.min_submit_sec !== undefined) {
        const ms = privRaw.anti_spam.min_submit_sec;
        if (typeof ms !== 'number' || !Number.isInteger(ms) || ms < 0 || ms > 30) {
          errors.push('private.anti_spam.min_submit_sec must be an integer between 0 and 30.');
        } else {
          antiSpam.min_submit_sec = ms;
        }
      }
    }
  }

  const normalizedActions: FormAction[] = [];
  if (!Array.isArray(privRaw.actions) || privRaw.actions.length < 1 || privRaw.actions.length > 10) {
    errors.push('private.actions must be an array with 1 to 10 backend actions.');
  } else {
    privRaw.actions.forEach((rawAction, idx) => {
      const prefix = `private.actions[${idx}]`;
      if (!isPlainObject(rawAction)) {
        errors.push(`${prefix} must be an object.`);
        return;
      }

      for (const key of Object.keys(rawAction)) {
        if (FORBIDDEN_RAW_ACTION_KEYS.has(key)) {
          errors.push(
            `${prefix}.${key} is forbidden — use server-configured aliases (to_alias or webhook_alias) instead of raw destinations or secrets.`
          );
        }
      }

      const type = rawAction.type;
      if (type === 'save_db') {
        const allowed = new Set(['type', 'collection']);
        for (const key of Object.keys(rawAction)) {
          if (!allowed.has(key) && !FORBIDDEN_RAW_ACTION_KEYS.has(key)) {
            errors.push(`Unexpected property "${prefix}.${key}".`);
          }
        }
        const collection =
          typeof rawAction.collection === 'string' && rawAction.collection.trim()
            ? rawAction.collection.trim()
            : id || 'submissions';
        if (!ALIAS_RE.test(collection)) {
          errors.push(`${prefix}.collection must match ^[a-z0-9][a-z0-9_-]{0,63}$.`);
        }
        normalizedActions.push({ type: 'save_db', collection });
      } else if (type === 'send_email') {
        const allowed = new Set(['type', 'to_alias', 'subject_template', 'reply_to_field']);
        for (const key of Object.keys(rawAction)) {
          if (!allowed.has(key) && !FORBIDDEN_RAW_ACTION_KEYS.has(key)) {
            errors.push(`Unexpected property "${prefix}.${key}".`);
          }
        }
        const toAlias = typeof rawAction.to_alias === 'string' ? rawAction.to_alias.trim() : '';
        if (!toAlias || !ALIAS_RE.test(toAlias)) {
          errors.push(
            `${prefix}.to_alias must be a server-configured alias matching ^[a-z0-9][a-z0-9_-]{0,63}$ (raw email addresses are not allowed).`
          );
        }
        const subjectTemplate =
          typeof rawAction.subject_template === 'string' ? rawAction.subject_template : undefined;
        if (subjectTemplate !== undefined) {
          if (subjectTemplate.length > 200) {
            errors.push(`${prefix}.subject_template must be at most 200 characters.`);
          }
          if (/[\r\n]/.test(subjectTemplate)) {
            errors.push(`${prefix}.subject_template must not contain line breaks.`);
          }
        }
        const replyToField =
          typeof rawAction.reply_to_field === 'string' ? rawAction.reply_to_field.trim() : '';
        if (replyToField) {
          if (!seenNames.has(replyToField)) {
            errors.push(`${prefix}.reply_to_field references unknown field "${replyToField}".`);
          } else {
            const ft = fieldTypeByName.get(replyToField);
            if (ft && ft !== 'email' && ft !== 'text') {
              errors.push(`${prefix}.reply_to_field must reference an email or text field.`);
            }
          }
        }
        const action: FormActionSendEmail = {
          type: 'send_email',
          to_alias: toAlias,
        };
        if (subjectTemplate) action.subject_template = subjectTemplate;
        if (replyToField) action.reply_to_field = replyToField;
        normalizedActions.push(action);
      } else if (type === 'webhook') {
        const allowed = new Set(['type', 'webhook_alias', 'include_meta']);
        for (const key of Object.keys(rawAction)) {
          if (!allowed.has(key) && !FORBIDDEN_RAW_ACTION_KEYS.has(key)) {
            errors.push(`Unexpected property "${prefix}.${key}".`);
          }
        }
        const webhookAlias =
          typeof rawAction.webhook_alias === 'string' ? rawAction.webhook_alias.trim() : '';
        if (!webhookAlias || !ALIAS_RE.test(webhookAlias)) {
          errors.push(
            `${prefix}.webhook_alias must be a server-configured alias matching ^[a-z0-9][a-z0-9_-]{0,63}$ (raw URLs are not allowed).`
          );
        }
        normalizedActions.push({
          type: 'webhook',
          webhook_alias: webhookAlias,
          include_meta:
            rawAction.include_meta === undefined ? true : Boolean(rawAction.include_meta),
        });
      } else {
        errors.push(`${prefix}.type must be "save_db", "send_email", or "webhook".`);
      }
    });
  }

  const response: FormResponseSpec = {
    mode: 'json',
    success_message: 'Thank you! Your submission has been received.',
    success_redirect: '',
  };
  if (privRaw.response !== undefined) {
    if (!isPlainObject(privRaw.response)) {
      errors.push('private.response must be an object.');
    } else {
      const mode = privRaw.response.mode ?? 'json';
      if (mode !== 'json' && mode !== 'redirect') {
        errors.push('private.response.mode must be "json" or "redirect".');
      } else {
        response.mode = mode;
      }

      if (privRaw.response.success_message !== undefined) {
        if (
          typeof privRaw.response.success_message !== 'string' ||
          privRaw.response.success_message.length > 400
        ) {
          errors.push('private.response.success_message must be a string up to 400 characters.');
        } else {
          response.success_message = privRaw.response.success_message;
        }
      }

      if (privRaw.response.success_redirect !== undefined) {
        if (typeof privRaw.response.success_redirect !== 'string') {
          errors.push('private.response.success_redirect must be a string.');
        } else {
          const redir = privRaw.response.success_redirect.trim();
          if (!isSafeRelativeRedirect(redir)) {
            errors.push(
              'private.response.success_redirect must be a relative same-origin path starting with a single "/".'
            );
          } else {
            response.success_redirect = redir;
          }
        }
      }

      if (response.mode === 'redirect' && !response.success_redirect) {
        errors.push('private.response.success_redirect is required when response.mode is "redirect".');
      }
    }
  }

  if (errors.length > 0) {
    return { ok: false, errors };
  }

  const normalized: DomainFormSpec = {
    schema_version: '1.0',
    id,
    public: {
      title,
      ...(description ? { description } : {}),
      submit_label: submitLabel,
      ui: normalizedUi,
      fields: normalizedFields,
    },
    private: {
      rate_limit: rateLimit,
      anti_spam: antiSpam,
      actions: normalizedActions,
      response,
    },
  };

  return { ok: true, errors: [], normalized };
}

export function extractPublicProjection(spec: DomainFormSpec): PublicFormProjection {
  return {
    schema_version: spec.schema_version,
    id: spec.id,
    public: {
      title: spec.public.title,
      ...(spec.public.description ? { description: spec.public.description } : {}),
      submit_label: spec.public.submit_label || 'Submit',
      ui: {
        layout: spec.public.ui?.layout || 'stacked',
        theme: spec.public.ui?.theme || 'inherit',
        accent_color: spec.public.ui?.accent_color || '#2563eb',
      },
      fields: spec.public.fields.map((f) => ({ ...f })),
    },
    anti_spam: {
      honeypot: spec.private.anti_spam?.honeypot !== false,
      require_token: spec.private.anti_spam?.require_token !== false,
    },
  };
}

export function evaluateCondition(
  cond: FormCondition | undefined,
  values: Record<string, unknown>
): boolean {
  if (!cond) return true;
  const raw = values[cond.field];
  const isEmpty =
    raw === undefined ||
    raw === null ||
    raw === false ||
    (typeof raw === 'string' && raw.trim() === '');

  switch (cond.op) {
    case 'empty':
      return isEmpty;
    case 'not_empty':
      return !isEmpty;
    case 'eq':
      return String(raw ?? '') === String(cond.value ?? '');
    case 'neq':
      return String(raw ?? '') !== String(cond.value ?? '');
    case 'in': {
      const list = Array.isArray(cond.value) ? cond.value.map(String) : [];
      return list.includes(String(raw ?? ''));
    }
    default:
      return true;
  }
}

export function validateFormSubmission(
  spec: DomainFormSpec,
  rawValues: Record<string, unknown>
): SubmissionValidationResult {
  const errors: Record<string, string> = {};
  const values: Record<string, string | number | boolean> = {};

  for (const field of spec.public.fields) {
    if (!evaluateCondition(field.visible_when, rawValues)) {
      continue;
    }

    const raw = rawValues[field.name];

    if (field.type === 'checkbox') {
      const checked = raw === true || raw === 'true' || raw === '1' || raw === 'on';
      if (field.required && !checked) {
        errors[field.name] = `${field.label} must be checked.`;
      } else {
        values[field.name] = checked;
      }
      continue;
    }

    const str =
      raw === undefined || raw === null
        ? field.default_value !== undefined
          ? String(field.default_value)
          : ''
        : String(raw).trim();

    if (str === '') {
      if (field.required) {
        errors[field.name] = `${field.label} is required.`;
      } else {
        values[field.name] = '';
      }
      continue;
    }

    if (field.min_length !== undefined && str.length < field.min_length) {
      errors[field.name] = `${field.label} must be at least ${field.min_length} characters.`;
      continue;
    }

    if (field.max_length !== undefined && str.length > field.max_length) {
      errors[field.name] = `${field.label} must be at most ${field.max_length} characters.`;
      continue;
    }

    if (field.type === 'email' && !EMAIL_RE.test(str)) {
      errors[field.name] = 'Enter a valid email address.';
      continue;
    }

    if (field.type === 'url') {
      try {
        const parsed = new URL(str);
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
          errors[field.name] = 'Enter an http:// or https:// URL.';
          continue;
        }
      } catch {
        errors[field.name] = 'Enter a valid URL.';
        continue;
      }
    }

    if (field.type === 'date' && !DATE_RE.test(str)) {
      errors[field.name] = 'Enter a valid date (YYYY-MM-DD).';
      continue;
    }

    if (field.type === 'number') {
      const num = Number(str);
      if (Number.isNaN(num)) {
        errors[field.name] = 'Enter a valid number.';
        continue;
      }
      if (field.min !== undefined && num < field.min) {
        errors[field.name] = `${field.label} must be at least ${field.min}.`;
        continue;
      }
      if (field.max !== undefined && num > field.max) {
        errors[field.name] = `${field.label} must be at most ${field.max}.`;
        continue;
      }
      values[field.name] = num;
      continue;
    }

    if ((field.type === 'select' || field.type === 'radio') && field.options) {
      const allowed = new Set(field.options.map((o) => o.value));
      if (!allowed.has(str)) {
        errors[field.name] = `Select a valid option for ${field.label}.`;
        continue;
      }
    }

    if (field.pattern) {
      try {
        const re = new RegExp(`^(?:${field.pattern})$`);
        if (!re.test(str)) {
          errors[field.name] = `${field.label} does not match the required format.`;
          continue;
        }
      } catch {
        // Ignore invalid client regex
      }
    }

    values[field.name] = str;
  }

  return {
    ok: Object.keys(errors).length === 0,
    errors,
    values,
  };
}

export function renderTemplate(
  template: string,
  values: Record<string, unknown>,
  meta: Record<string, string> = {}
): string {
  const rendered = template.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_, key: string) => {
    if (Object.prototype.hasOwnProperty.call(values, key)) {
      return String(values[key] ?? '');
    }
    if (Object.prototype.hasOwnProperty.call(meta, key)) {
      return meta[key];
    }
    return '';
  });
  return rendered.replace(/[\r\n]+/g, ' ').trim();
}

export function simulateBackendExecution(
  spec: DomainFormSpec,
  values: Record<string, string | number | boolean>,
  host = 'example.com'
): SimulatedActionStep[] {
  const meta = { host, form_id: spec.id };
  return spec.private.actions.map((action) => {
    if (action.type === 'save_db') {
      const col = action.collection || spec.id;
      return {
        action: 'save_db',
        status: 'ok',
        summary: `Stored row in storage/domains/${host}/forms.sqlite`,
        detail: `collection="${col}" (${Object.keys(values).length} fields)`,
      };
    }
    if (action.type === 'send_email') {
      const subject = renderTemplate(
        action.subject_template || `[{{host}}] New submission: {{form_id}}`,
        values,
        meta
      );
      const replyTo =
        action.reply_to_field && values[action.reply_to_field]
          ? ` · Reply-To: ${String(values[action.reply_to_field])}`
          : '';
      return {
        action: 'send_email',
        status: 'ok',
        summary: `Dispatched via MailService to alias "${action.to_alias}"`,
        detail: `Subject: "${subject}"${replyTo}`,
      };
    }
    return {
      action: 'webhook',
      status: 'ok',
      summary: `POST signed JSON payload to alias "${action.webhook_alias}"`,
      detail: `HMAC-SHA256 header · include_meta=${action.include_meta !== false ? 'true' : 'false'}`,
    };
  });
}

export function buildEmbedSnippet(formId: string): string {
  const safeId = FORM_ID_RE.test(formId) ? formId : 'contact';
  return [
    `<papihost-form id="${safeId}"></papihost-form>`,
    `<script src="/_forms/runtime.js" defer></script>`,
  ].join('\n');
}

export function buildStarterIndexHtml(spec: DomainFormSpec): string {
  const escapeHtml = (s: string) =>
    s
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');

  const safeTitle = escapeHtml(spec.public.title);
  const safeId = escapeHtml(spec.id);

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${safeTitle}</title>
  <style>
    * { box-sizing: border-box; }
    body {
      margin: 0;
      min-height: 100vh;
      font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      background: #f8fafc;
      color: #0f172a;
      display: grid;
      place-items: center;
      padding: 2rem 1rem;
    }
    .shell {
      width: 100%;
      max-width: 640px;
      background: #ffffff;
      border: 1px solid #e2e8f0;
      border-radius: 14px;
      padding: 2rem;
    }
  </style>
</head>
<body>
  <main class="shell">
    <papihost-form id="${safeId}"></papihost-form>
  </main>
  <script src="/_forms/runtime.js" defer></script>
</body>
</html>
`;
}

export function buildMcpUpsertPayload(
  host: string,
  spec: DomainFormSpec
): Record<string, unknown> {
  return {
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: {
      name: 'papihost_forms_upsert',
      arguments: {
        host: host.trim() || 'example.com',
        form: spec,
      },
    },
  };
}

export function createDefaultField(
  type: FormFieldType,
  existingNames: string[]
): FormFieldSpec {
  const used = new Set(existingNames);
  const base = type === 'textarea' ? 'message' : type === 'checkbox' ? 'consent' : type;
  let candidate = base;
  let counter = 2;
  while (used.has(candidate)) {
    candidate = `${base}_${counter}`;
    counter += 1;
  }

  const labelMap: Record<FormFieldType, string> = {
    text: 'Full Name',
    email: 'Email Address',
    textarea: 'Message',
    number: 'Quantity',
    tel: 'Phone Number',
    url: 'Website URL',
    select: 'Topic',
    radio: 'Preferred Plan',
    checkbox: 'I agree to be contacted',
    date: 'Preferred Date',
    hidden: 'Source Campaign',
  };

  const field: FormFieldSpec = {
    name: candidate,
    type,
    label: labelMap[type],
    required: type === 'email' || type === 'text',
    width: 'full',
  };

  if (type === 'textarea') {
    field.rows = 4;
    field.max_length = 2000;
    field.placeholder = 'Tell us how we can help...';
  } else if (type === 'email') {
    field.placeholder = 'you@company.com';
  } else if (type === 'tel') {
    field.placeholder = '+1 (555) 234-5678';
  } else if (type === 'url') {
    field.placeholder = 'https://example.com';
  } else if (type === 'select' || type === 'radio') {
    field.options = [
      { value: 'general', label: 'General inquiry' },
      { value: 'sales', label: 'Sales & pricing' },
      { value: 'support', label: 'Technical support' },
    ];
  } else if (type === 'hidden') {
    field.default_value = 'website';
    field.required = false;
  }

  return field;
}

export const FORM_TEMPLATES: ReadonlyArray<{
  key: string;
  name: string;
  summary: string;
  spec: DomainFormSpec;
}> = [
  {
    key: 'contact',
    name: 'Contact & Inquiry',
    summary: 'Two-column contact form with conditional company field, SQLite log, and sales email.',
    spec: {
      schema_version: '1.0',
      id: 'contact',
      public: {
        title: 'Get in touch',
        description: 'Questions about hosting, partnerships, or custom deployments? Send us a note.',
        submit_label: 'Send message',
        ui: {
          layout: 'two_column',
          theme: 'inherit',
          accent_color: '#2563eb',
        },
        fields: [
          {
            name: 'full_name',
            type: 'text',
            label: 'Full name',
            placeholder: 'Alex Rivera',
            required: true,
            min_length: 2,
            max_length: 120,
            width: 'half',
          },
          {
            name: 'email',
            type: 'email',
            label: 'Work email',
            placeholder: 'alex@studio.io',
            required: true,
            width: 'half',
          },
          {
            name: 'topic',
            type: 'select',
            label: 'Inquiry type',
            required: true,
            width: 'half',
            options: [
              { value: 'general', label: 'General question' },
              { value: 'enterprise', label: 'Enterprise / Agency' },
              { value: 'support', label: 'Technical support' },
            ],
          },
          {
            name: 'company',
            type: 'text',
            label: 'Company name',
            placeholder: 'Acme Studio',
            required: true,
            width: 'half',
            visible_when: {
              field: 'topic',
              op: 'eq',
              value: 'enterprise',
            },
          },
          {
            name: 'message',
            type: 'textarea',
            label: 'Message',
            placeholder: 'Share your project goals or timeline...',
            required: true,
            min_length: 10,
            max_length: 3000,
            rows: 4,
            width: 'full',
          },
          {
            name: 'privacy_ok',
            type: 'checkbox',
            label: 'I consent to my inquiry being stored to respond to my request.',
            required: true,
            width: 'full',
          },
        ],
      },
      private: {
        rate_limit: { max_requests: 5, window_sec: 300 },
        anti_spam: { honeypot: true, require_token: true, min_submit_sec: 2 },
        actions: [
          { type: 'save_db', collection: 'contact' },
          {
            type: 'send_email',
            to_alias: 'sales',
            subject_template: '[{{host}}] Contact from {{full_name}} ({{topic}})',
            reply_to_field: 'email',
          },
        ],
        response: {
          mode: 'json',
          success_message: 'Thanks! Your message has been sent and our team will reply shortly.',
          success_redirect: '',
        },
      },
    },
  },
  {
    key: 'waitlist',
    name: 'Product Waitlist',
    summary: 'Compact early-access signup saving directly to per-domain SQLite and triggering a webhook.',
    spec: {
      schema_version: '1.0',
      id: 'waitlist',
      public: {
        title: 'Join the early access list',
        description: 'Be first in line when new beta seats open up.',
        submit_label: 'Request invite',
        ui: {
          layout: 'stacked',
          theme: 'inherit',
          accent_color: '#0f766e',
        },
        fields: [
          {
            name: 'email',
            type: 'email',
            label: 'Email address',
            placeholder: 'founder@company.com',
            required: true,
            width: 'full',
          },
          {
            name: 'role',
            type: 'radio',
            label: 'Primary role',
            required: true,
            width: 'full',
            options: [
              { value: 'founder', label: 'Founder / Product' },
              { value: 'engineer', label: 'Software Engineer' },
              { value: 'agency', label: 'Agency / Consultant' },
            ],
          },
          {
            name: 'team_size',
            type: 'number',
            label: 'Team size',
            placeholder: '5',
            required: false,
            min: 1,
            max: 5000,
            width: 'full',
          },
        ],
      },
      private: {
        rate_limit: { max_requests: 8, window_sec: 600 },
        anti_spam: { honeypot: true, require_token: true, min_submit_sec: 1 },
        actions: [
          { type: 'save_db', collection: 'waitlist' },
          { type: 'webhook', webhook_alias: 'crm_leads', include_meta: true },
        ],
        response: {
          mode: 'json',
          success_message: 'You are on the list! Watch your inbox for an invite.',
          success_redirect: '',
        },
      },
    },
  },
  {
    key: 'quote',
    name: 'Project Quote Request',
    summary: 'Scoped project intake with budget selector, target launch date, and email + CRM actions.',
    spec: {
      schema_version: '1.0',
      id: 'quote_request',
      public: {
        title: 'Request a project estimate',
        description: 'Tell us about your scope and we will follow up within 2 business days.',
        submit_label: 'Submit brief',
        ui: {
          layout: 'two_column',
          theme: 'inherit',
          accent_color: '#2563eb',
        },
        fields: [
          {
            name: 'client_name',
            type: 'text',
            label: 'Your name',
            required: true,
            width: 'half',
          },
          {
            name: 'client_email',
            type: 'email',
            label: 'Email',
            required: true,
            width: 'half',
          },
          {
            name: 'budget',
            type: 'select',
            label: 'Estimated budget',
            required: true,
            width: 'half',
            options: [
              { value: 'under_5k', label: 'Under $5,000' },
              { value: '5k_15k', label: '$5,000 – $15,000' },
              { value: '15k_50k', label: '$15,000 – $50,000' },
              { value: 'over_50k', label: '$50,000+' },
            ],
          },
          {
            name: 'launch_date',
            type: 'date',
            label: 'Target launch date',
            required: false,
            width: 'half',
          },
          {
            name: 'site_url',
            type: 'url',
            label: 'Current website (optional)',
            placeholder: 'https://your-site.com',
            required: false,
            width: 'full',
          },
          {
            name: 'brief',
            type: 'textarea',
            label: 'Project summary',
            required: true,
            min_length: 20,
            max_length: 4000,
            rows: 5,
            width: 'full',
          },
        ],
      },
      private: {
        rate_limit: { max_requests: 4, window_sec: 600 },
        anti_spam: { honeypot: true, require_token: true, min_submit_sec: 3 },
        actions: [
          { type: 'save_db', collection: 'quotes' },
          {
            type: 'send_email',
            to_alias: 'sales',
            subject_template: '[{{host}}] Quote ({{budget}}) from {{client_name}}',
            reply_to_field: 'client_email',
          },
          { type: 'webhook', webhook_alias: 'crm_leads', include_meta: true },
        ],
        response: {
          mode: 'json',
          success_message: 'Brief received! We will review your scope and reply shortly.',
          success_redirect: '',
        },
      },
    },
  },
  {
    key: 'feedback',
    name: 'Customer Feedback',
    summary: 'Lightweight rating + optional follow-up email that appears only when requested.',
    spec: {
      schema_version: '1.0',
      id: 'feedback',
      public: {
        title: 'Share your feedback',
        description: 'Help us improve your experience.',
        submit_label: 'Send feedback',
        ui: {
          layout: 'stacked',
          theme: 'inherit',
          accent_color: '#1d4ed8',
        },
        fields: [
          {
            name: 'rating',
            type: 'radio',
            label: 'How satisfied are you?',
            required: true,
            width: 'full',
            options: [
              { value: '5', label: '5 — Excellent' },
              { value: '4', label: '4 — Good' },
              { value: '3', label: '3 — Neutral' },
              { value: '2', label: '2 — Needs work' },
              { value: '1', label: '1 — Poor' },
            ],
          },
          {
            name: 'comments',
            type: 'textarea',
            label: 'What stood out or could be improved?',
            required: true,
            min_length: 5,
            max_length: 2000,
            rows: 4,
            width: 'full',
          },
          {
            name: 'want_reply',
            type: 'checkbox',
            label: 'I would like someone to follow up with me',
            required: false,
            width: 'full',
          },
          {
            name: 'reply_email',
            type: 'email',
            label: 'Follow-up email',
            placeholder: 'you@example.com',
            required: true,
            width: 'full',
            visible_when: {
              field: 'want_reply',
              op: 'eq',
              value: true,
            },
          },
        ],
      },
      private: {
        rate_limit: { max_requests: 10, window_sec: 300 },
        anti_spam: { honeypot: true, require_token: true, min_submit_sec: 1 },
        actions: [{ type: 'save_db', collection: 'feedback' }],
        response: {
          mode: 'json',
          success_message: 'Thank you for your feedback!',
          success_redirect: '',
        },
      },
    },
  },
];

const SUBMISSION_META_COLUMNS = ['id', 'form_id', 'collection', 'created_at'] as const;
const SUBMISSION_META_SET = new Set<string>(SUBMISSION_META_COLUMNS);

function escapeCsvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number') {
    return Number.isFinite(value) ? String(value) : '';
  }
  if (typeof value === 'boolean') {
    return value ? 'true' : 'false';
  }
  let text = typeof value === 'string' ? value : JSON.stringify(value);
  // Neutralize spreadsheet formula injection on untrusted string payloads
  if (/^[=+\-@\t\r]/.test(text)) {
    text = `'${text}`;
  }
  if (/[",\r\n]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

function normalizeActionResult(raw: unknown): SubmissionActionResult | null {
  if (!isPlainObject(raw)) return null;
  const type = typeof raw.type === 'string' && raw.type.trim() ? raw.type.trim() : '';
  if (!type) return null;
  const status =
    typeof raw.status === 'string' && raw.status.trim() ? raw.status.trim().toLowerCase() : 'ok';

  const result: SubmissionActionResult = { type, status };
  if (typeof raw.collection === 'string' && raw.collection) result.collection = raw.collection;
  if (typeof raw.submission_id === 'string' && raw.submission_id) {
    result.submission_id = raw.submission_id;
  }
  if (typeof raw.to_alias === 'string' && raw.to_alias) result.to_alias = raw.to_alias;
  if (typeof raw.webhook_alias === 'string' && raw.webhook_alias) {
    result.webhook_alias = raw.webhook_alias;
  }
  if (typeof raw.mail_id === 'string' || raw.mail_id === null) result.mail_id = raw.mail_id;
  if (typeof raw.http_status === 'number' && Number.isFinite(raw.http_status)) {
    result.http_status = raw.http_status;
  }
  if (typeof raw.error === 'string' && raw.error.trim()) result.error = raw.error.trim();
  return result;
}

export function normalizeSubmissionRecord(raw: unknown): DomainFormSubmission | null {
  if (!isPlainObject(raw)) return null;
  const id =
    typeof raw.id === 'string' || typeof raw.id === 'number' ? raw.id : '';
  if (id === '') return null;

  const formId = typeof raw.form_id === 'string' ? raw.form_id : '';
  const collection = typeof raw.collection === 'string' ? raw.collection : formId;
  const payloadSource = isPlainObject(raw.payload)
    ? raw.payload
    : isPlainObject(raw.values)
      ? raw.values
      : {};
  const rawActions = Array.isArray(raw.action_results)
    ? raw.action_results
    : Array.isArray(raw.actions)
      ? raw.actions
      : [];
  const actionResults = rawActions
    .map((item) => normalizeActionResult(item))
    .filter((item): item is SubmissionActionResult => item !== null);

  return {
    id,
    form_id: formId,
    collection,
    payload: payloadSource,
    meta: isPlainObject(raw.meta) ? raw.meta : undefined,
    action_results: actionResults,
    ip_hash: typeof raw.ip_hash === 'string' ? raw.ip_hash : undefined,
    created_at: typeof raw.created_at === 'string' ? raw.created_at : '',
  };
}

export function getSubmissionActionResults(
  sub: DomainFormSubmission
): SubmissionActionResult[] {
  const source = Array.isArray(sub.action_results)
    ? sub.action_results
    : Array.isArray(sub.actions)
      ? sub.actions
      : [];
  return source
    .map((item) => normalizeActionResult(item))
    .filter((item): item is SubmissionActionResult => item !== null);
}

export function matchesSubmissionSearch(sub: DomainFormSubmission, rawQuery: string): boolean {
  const query = rawQuery.trim().toLowerCase();
  if (!query) return true;

  const tokens = query.split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return true;

  const payload = isPlainObject(sub.payload)
    ? sub.payload
    : isPlainObject(sub.values)
      ? sub.values
      : {};
  const actionResults = getSubmissionActionResults(sub);

  const haystackParts: string[] = [
    String(sub.id ?? ''),
    sub.form_id || '',
    sub.collection || '',
    sub.created_at || '',
  ];

  for (const [key, val] of Object.entries(payload)) {
    haystackParts.push(key);
    if (val !== null && val !== undefined) {
      haystackParts.push(typeof val === 'string' ? val : JSON.stringify(val));
    }
  }

  for (const act of actionResults) {
    haystackParts.push(act.type, act.status);
    if (act.collection) haystackParts.push(act.collection);
    if (act.to_alias) haystackParts.push(act.to_alias);
    if (act.webhook_alias) haystackParts.push(act.webhook_alias);
    if (act.error) haystackParts.push(act.error);
    if (act.http_status !== undefined) haystackParts.push(`http ${act.http_status}`);
  }

  const haystack = haystackParts.join(' ').toLowerCase();
  return tokens.every((token) => haystack.includes(token));
}

export function serializeSubmissionsToCsv(submissions: DomainFormSubmission[]): string {
  const payloadKeys: string[] = [];
  const seenKeys = new Set<string>();

  for (const sub of submissions) {
    const payload = isPlainObject(sub.payload)
      ? sub.payload
      : isPlainObject(sub.values)
        ? sub.values
        : null;
    if (payload) {
      for (const key of Object.keys(payload)) {
        if (!seenKeys.has(key)) {
          seenKeys.add(key);
          payloadKeys.push(key);
        }
      }
    }
  }

  const headers = [
    ...SUBMISSION_META_COLUMNS,
    ...payloadKeys.map((key) => (SUBMISSION_META_SET.has(key) ? `field_${key}` : key)),
  ];

  const rows: string[] = [headers.map((h) => escapeCsvCell(h)).join(',')];

  for (const sub of submissions) {
    const payload = isPlainObject(sub.payload)
      ? sub.payload
      : isPlainObject(sub.values)
        ? sub.values
        : {};
    const cells: unknown[] = [
      sub.id,
      sub.form_id,
      sub.collection,
      sub.created_at,
      ...payloadKeys.map((key) => payload[key]),
    ];
    rows.push(cells.map((cell) => escapeCsvCell(cell)).join(','));
  }

  return rows.join('\r\n');
}

export function serializeSubmissionsToJson(
  submissions: DomainFormSubmission[],
  options: { host: string; formId?: string; exportedAt?: string }
): string {
  return JSON.stringify(
    {
      host: options.host,
      form_id: options.formId ? options.formId : null,
      exported_at: options.exportedAt || new Date().toISOString(),
      count: submissions.length,
      submissions,
    },
    null,
    2
  );
}

export function buildSubmissionsExportFilename(
  host: string,
  formId: string | undefined,
  extension: 'csv' | 'json',
  dateStamp?: string
): string {
  const safeHost = (host || 'domain').toLowerCase().replace(/[^a-z0-9.-]+/g, '_');
  const safeForm = formId ? `_${formId.toLowerCase().replace(/[^a-z0-9_-]+/g, '_')}` : '';
  const stamp = dateStamp || new Date().toISOString().slice(0, 10);
  return `submissions_${safeHost}${safeForm}_${stamp}.${extension}`;
}

