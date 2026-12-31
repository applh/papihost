<?php
declare(strict_types=1);

namespace PapiHost\Forms;

/**
 * Authoritative v1.0 Domain Form JSON schema validator, normalizer,
 * public-projection stripper, conditional-rule evaluator, and submission validator.
 *
 * Security invariants:
 * - Zero executable code or eval(): strictly allowlisted field types, operators, and actions.
 * - Backend destinations are strictly alias-based (to_alias, webhook_alias) — no raw emails,
 *   URLs, or credentials are permitted in form JSON definitions.
 * - Relative same-origin redirect paths only (blocks open redirects and javascript:/data: URLs).
 */
final class FormSchemaValidator
{
    public const SCHEMA_VERSION = '1.0';
    public const MAX_JSON_BYTES = 131072; // 128 KB
    public const MAX_FIELDS = 40;
    public const MAX_ACTIONS = 10;
    public const MAX_OPTIONS = 50;

    private function __construct()
    {
    }

    /** @var string[] */
    public const ALLOWED_FIELD_TYPES = [
        'text',
        'email',
        'textarea',
        'number',
        'tel',
        'url',
        'select',
        'radio',
        'checkbox',
        'date',
        'hidden',
    ];

    /** @var string[] */
    public const ALLOWED_OPERATORS = [
        'eq',
        'neq',
        'in',
        'not_empty',
        'empty',
    ];

    /** @var string[] */
    public const ALLOWED_ACTION_TYPES = [
        'save_db',
        'send_email',
        'webhook',
    ];

    /** @var string[] */
    public const RESERVED_FIELD_NAMES = [
        '_form_id',
        '_form_version',
        '_token',
        '_hp_field',
        '_submitted_at',
    ];

    /**
     * Validates a raw JSON string or decoded array against Domain Form Schema v1.0.
     *
     * @param string|array<string, mixed> $input
     * @return array{
     *   valid: bool,
     *   errors: string[],
     *   normalized: ?array<string, mixed>,
     *   public_projection: ?array<string, mixed>,
     *   version_hash: ?string
     * }
     */
    public static function validate(string|array $input): array
    {
        if (is_string($input)) {
            if (strlen($input) > self::MAX_JSON_BYTES) {
                return self::fail(['Form JSON exceeds maximum size of ' . self::MAX_JSON_BYTES . ' bytes.']);
            }
            if (str_contains($input, "\0")) {
                return self::fail(['Form JSON must not contain null bytes.']);
            }
            $decoded = json_decode($input, true);
            if (!is_array($decoded)) {
                return self::fail(['Form definition must be a valid JSON object.']);
            }
        } else {
            $encoded = json_encode($input);
            if (!is_string($encoded) || strlen($encoded) > self::MAX_JSON_BYTES) {
                return self::fail(['Form definition exceeds maximum serialized size of ' . self::MAX_JSON_BYTES . ' bytes.']);
            }
            $decoded = $input;
        }

        $errors = [];

        $schemaVersion = is_string($decoded['schema_version'] ?? null) ? trim($decoded['schema_version']) : '';
        if ($schemaVersion !== self::SCHEMA_VERSION) {
            $errors[] = sprintf('schema_version must be "%s".', self::SCHEMA_VERSION);
        }

        $formId = is_string($decoded['id'] ?? null) ? strtolower(trim($decoded['id'])) : '';
        if (!self::isValidSlug($formId)) {
            $errors[] = 'id must match ^[a-z0-9][a-z0-9_-]{0,63}$.';
        }

        // Validate public section
        $publicRaw = $decoded['public'] ?? null;
        if (!is_array($publicRaw)) {
            $errors[] = 'public section must be an object.';
            return self::fail($errors);
        }

        $title = self::cleanSingleLine((string) ($publicRaw['title'] ?? ''), 140);
        if ($title === '') {
            $errors[] = 'public.title is required (1-140 chars).';
        }

        $description = self::cleanMultiLine((string) ($publicRaw['description'] ?? ''), 600);
        $submitLabel = self::cleanSingleLine((string) ($publicRaw['submit_label'] ?? 'Submit'), 60);
        if ($submitLabel === '') {
            $submitLabel = 'Submit';
        }

        $uiRaw = is_array($publicRaw['ui'] ?? null) ? $publicRaw['ui'] : [];
        $layout = is_string($uiRaw['layout'] ?? null) ? strtolower(trim($uiRaw['layout'])) : 'stacked';
        if (!in_array($layout, ['stacked', 'two_column'], true)) {
            $errors[] = 'public.ui.layout must be "stacked" or "two_column".';
        }
        $theme = is_string($uiRaw['theme'] ?? null) ? strtolower(trim($uiRaw['theme'])) : 'inherit';
        if (!in_array($theme, ['inherit', 'light', 'dark'], true)) {
            $errors[] = 'public.ui.theme must be "inherit", "light", or "dark".';
        }
        $accentColor = is_string($uiRaw['accent_color'] ?? null) ? trim($uiRaw['accent_color']) : '#2563eb';
        if ($accentColor === '') {
            $accentColor = '#2563eb';
        } elseif (preg_match('/^#[0-9a-fA-F]{6}$/', $accentColor) !== 1) {
            $errors[] = 'public.ui.accent_color must be a 6-digit hex color (e.g. #2563eb).';
        }

        $fieldsRaw = $publicRaw['fields'] ?? null;
        if (!is_array($fieldsRaw) || count($fieldsRaw) === 0) {
            $errors[] = 'public.fields must be a non-empty array.';
            $fieldsRaw = [];
        } elseif (count($fieldsRaw) > self::MAX_FIELDS) {
            $errors[] = sprintf('public.fields cannot exceed %d fields.', self::MAX_FIELDS);
        }

        $normalizedFields = [];
        $seenFieldNames = [];
        foreach ($fieldsRaw as $idx => $fieldRaw) {
            $prefix = sprintf('public.fields[%d]', $idx);
            if (!is_array($fieldRaw)) {
                $errors[] = $prefix . ' must be an object.';
                continue;
            }

            $name = is_string($fieldRaw['name'] ?? null) ? strtolower(trim($fieldRaw['name'])) : '';
            if (!self::isValidFieldName($name)) {
                $errors[] = $prefix . '.name must match ^[a-z][a-z0-9_]{0,63}$.';
            } elseif (in_array($name, self::RESERVED_FIELD_NAMES, true)) {
                $errors[] = $prefix . '.name uses a reserved system field name: ' . $name;
            } elseif (isset($seenFieldNames[$name])) {
                $errors[] = $prefix . '.name is duplicated: ' . $name;
            } else {
                $seenFieldNames[$name] = true;
            }

            $type = is_string($fieldRaw['type'] ?? null) ? strtolower(trim($fieldRaw['type'])) : '';
            if (!in_array($type, self::ALLOWED_FIELD_TYPES, true)) {
                $errors[] = $prefix . '.type is unsupported: ' . $type;
            }

            $label = self::cleanSingleLine((string) ($fieldRaw['label'] ?? ''), 160);
            if ($label === '') {
                $errors[] = $prefix . '.label is required.';
            }

            $field = [
                'name' => $name,
                'type' => $type,
                'label' => $label,
                'required' => (bool) ($fieldRaw['required'] ?? false),
                'width' => (($fieldRaw['width'] ?? 'full') === 'half') ? 'half' : 'full',
            ];

            if (isset($fieldRaw['placeholder']) && is_string($fieldRaw['placeholder'])) {
                $ph = self::cleanSingleLine($fieldRaw['placeholder'], 200);
                if ($ph !== '') {
                    $field['placeholder'] = $ph;
                }
            }

            if (isset($fieldRaw['help_text']) && is_string($fieldRaw['help_text'])) {
                $help = self::cleanSingleLine($fieldRaw['help_text'], 300);
                if ($help !== '') {
                    $field['help_text'] = $help;
                }
            }

            if (array_key_exists('default_value', $fieldRaw) && $fieldRaw['default_value'] !== null) {
                $dv = $fieldRaw['default_value'];
                if (is_string($dv)) {
                    $field['default_value'] = mb_substr($dv, 0, 500, 'UTF-8');
                } elseif (is_int($dv) || is_float($dv) || is_bool($dv)) {
                    $field['default_value'] = $dv;
                } else {
                    $errors[] = $prefix . '.default_value must be string, number, or boolean.';
                }
            }

            if (isset($fieldRaw['min_length'])) {
                $minLen = (int) $fieldRaw['min_length'];
                if ($minLen < 0 || $minLen > 10000) {
                    $errors[] = $prefix . '.min_length must be between 0 and 10000.';
                } else {
                    $field['min_length'] = $minLen;
                }
            }

            if (isset($fieldRaw['max_length'])) {
                $maxLen = (int) $fieldRaw['max_length'];
                if ($maxLen < 1 || $maxLen > 10000) {
                    $errors[] = $prefix . '.max_length must be between 1 and 10000.';
                } else {
                    $field['max_length'] = $maxLen;
                }
            }

            if (isset($field['min_length'], $field['max_length']) && $field['min_length'] > $field['max_length']) {
                $errors[] = $prefix . '.min_length cannot exceed max_length.';
            }

            if (isset($fieldRaw['min']) && is_numeric($fieldRaw['min'])) {
                $field['min'] = (float) $fieldRaw['min'];
            }
            if (isset($fieldRaw['max']) && is_numeric($fieldRaw['max'])) {
                $field['max'] = (float) $fieldRaw['max'];
            }
            if (isset($field['min'], $field['max']) && $field['min'] > $field['max']) {
                $errors[] = $prefix . '.min cannot exceed max.';
            }

            if (isset($fieldRaw['rows']) && is_numeric($fieldRaw['rows'])) {
                $field['rows'] = max(2, min(20, (int) $fieldRaw['rows']));
            }

            if (isset($fieldRaw['pattern']) && is_string($fieldRaw['pattern']) && trim($fieldRaw['pattern']) !== '') {
                $pattern = trim($fieldRaw['pattern']);
                if (strlen($pattern) > 200) {
                    $errors[] = $prefix . '.pattern exceeds 200 characters.';
                } elseif (@preg_match('/' . str_replace('/', '\\/', $pattern) . '/u', '') === false) {
                    $errors[] = $prefix . '.pattern is not a valid regular expression.';
                } else {
                    $field['pattern'] = $pattern;
                }
            }

            if (in_array($type, ['select', 'radio'], true)) {
                $optionsRaw = $fieldRaw['options'] ?? null;
                if (!is_array($optionsRaw) || count($optionsRaw) === 0) {
                    $errors[] = $prefix . '.options is required for select/radio fields.';
                } elseif (count($optionsRaw) > self::MAX_OPTIONS) {
                    $errors[] = sprintf('%s.options cannot exceed %d options.', $prefix, self::MAX_OPTIONS);
                } else {
                    $normOpts = [];
                    foreach ($optionsRaw as $oIdx => $opt) {
                        if (is_string($opt)) {
                            $v = self::cleanSingleLine($opt, 120);
                            if ($v !== '') {
                                $normOpts[] = ['value' => $v, 'label' => $v];
                            }
                            continue;
                        }
                        if (!is_array($opt)) {
                            $errors[] = sprintf('%s.options[%d] must be an object.', $prefix, $oIdx);
                            continue;
                        }
                        $val = self::cleanSingleLine((string) ($opt['value'] ?? ''), 120);
                        $lbl = self::cleanSingleLine((string) ($opt['label'] ?? $val), 160);
                        if ($val === '' || $lbl === '') {
                            $errors[] = sprintf('%s.options[%d] requires non-empty value and label.', $prefix, $oIdx);
                        } else {
                            $normOpts[] = ['value' => $val, 'label' => $lbl];
                        }
                    }
                    $field['options'] = $normOpts;
                }
            }

            if (isset($fieldRaw['visible_when']) && $fieldRaw['visible_when'] !== null) {
                $cond = $fieldRaw['visible_when'];
                if (!is_array($cond)) {
                    $errors[] = $prefix . '.visible_when must be an object.';
                } else {
                    $cField = is_string($cond['field'] ?? null) ? strtolower(trim($cond['field'])) : '';
                    $cOp = is_string($cond['op'] ?? null) ? strtolower(trim($cond['op'])) : '';
                    if (!self::isValidFieldName($cField)) {
                        $errors[] = $prefix . '.visible_when.field must be a valid field name.';
                    } elseif ($cField === $name) {
                        $errors[] = $prefix . '.visible_when cannot reference itself.';
                    }
                    if (!in_array($cOp, self::ALLOWED_OPERATORS, true)) {
                        $errors[] = $prefix . '.visible_when.op is invalid: ' . $cOp;
                    }
                    $normCond = ['field' => $cField, 'op' => $cOp];
                    if (in_array($cOp, ['eq', 'neq'], true)) {
                        if (!array_key_exists('value', $cond)) {
                            $errors[] = $prefix . '.visible_when.value is required for eq/neq.';
                        } else {
                            $normCond['value'] = is_bool($cond['value']) || is_numeric($cond['value'])
                                ? $cond['value']
                                : self::cleanSingleLine((string) $cond['value'], 200);
                        }
                    } elseif ($cOp === 'in') {
                        if (!is_array($cond['value'] ?? null) || count($cond['value']) === 0 || count($cond['value']) > 20) {
                            $errors[] = $prefix . '.visible_when.value must be an array of 1-20 values for op "in".';
                        } else {
                            $normCond['value'] = array_values(array_map(
                                static fn($v): string => self::cleanSingleLine((string) $v, 120),
                                $cond['value']
                            ));
                        }
                    }
                    $field['visible_when'] = $normCond;
                }
            }

            $normalizedFields[] = $field;
        }

        // Cross-check visible_when field references
        foreach ($normalizedFields as $idx => $field) {
            if (isset($field['visible_when']['field']) && !isset($seenFieldNames[$field['visible_when']['field']])) {
                $errors[] = sprintf(
                    'public.fields[%d].visible_when references unknown field "%s".',
                    $idx,
                    (string) $field['visible_when']['field']
                );
            }
        }

        // Validate private section
        $privateRaw = $decoded['private'] ?? null;
        if (!is_array($privateRaw)) {
            $errors[] = 'private section must be an object.';
            return self::fail($errors);
        }

        $rateRaw = is_array($privateRaw['rate_limit'] ?? null) ? $privateRaw['rate_limit'] : [];
        $maxReq = isset($rateRaw['max_requests']) ? (int) $rateRaw['max_requests'] : 5;
        $windowSec = isset($rateRaw['window_sec']) ? (int) $rateRaw['window_sec'] : 300;
        if ($maxReq < 1 || $maxReq > 120) {
            $errors[] = 'private.rate_limit.max_requests must be between 1 and 120.';
        }
        if ($windowSec < 10 || $windowSec > 86400) {
            $errors[] = 'private.rate_limit.window_sec must be between 10 and 86400.';
        }

        $spamRaw = is_array($privateRaw['anti_spam'] ?? null) ? $privateRaw['anti_spam'] : [];
        $minSubmitSec = isset($spamRaw['min_submit_sec']) ? (int) $spamRaw['min_submit_sec'] : 2;
        if ($minSubmitSec < 0 || $minSubmitSec > 30) {
            $errors[] = 'private.anti_spam.min_submit_sec must be between 0 and 30.';
        }

        $actionsRaw = $privateRaw['actions'] ?? null;
        if (!is_array($actionsRaw) || count($actionsRaw) === 0) {
            $errors[] = 'private.actions must contain at least one action.';
            $actionsRaw = [];
        } elseif (count($actionsRaw) > self::MAX_ACTIONS) {
            $errors[] = sprintf('private.actions cannot exceed %d actions.', self::MAX_ACTIONS);
        }

        $normalizedActions = [];
        foreach ($actionsRaw as $aIdx => $actionRaw) {
            $aPrefix = sprintf('private.actions[%d]', $aIdx);
            if (!is_array($actionRaw)) {
                $errors[] = $aPrefix . ' must be an object.';
                continue;
            }
            $aType = is_string($actionRaw['type'] ?? null) ? strtolower(trim($actionRaw['type'])) : '';
            if (!in_array($aType, self::ALLOWED_ACTION_TYPES, true)) {
                $errors[] = $aPrefix . '.type is unsupported: ' . $aType;
                continue;
            }

            if ($aType === 'save_db') {
                $collection = is_string($actionRaw['collection'] ?? null) && trim($actionRaw['collection']) !== ''
                    ? strtolower(trim($actionRaw['collection']))
                    : $formId;
                if (!self::isValidSlug($collection)) {
                    $errors[] = $aPrefix . '.collection must match ^[a-z0-9][a-z0-9_-]{0,63}$.';
                }
                $normalizedActions[] = [
                    'type' => 'save_db',
                    'collection' => $collection,
                ];
            } elseif ($aType === 'send_email') {
                if (isset($actionRaw['to']) || isset($actionRaw['email'])) {
                    $errors[] = $aPrefix . ' must use to_alias (raw email addresses are forbidden in form JSON).';
                }
                $toAlias = is_string($actionRaw['to_alias'] ?? null) ? strtolower(trim($actionRaw['to_alias'])) : '';
                if (!self::isValidSlug($toAlias)) {
                    $errors[] = $aPrefix . '.to_alias must be a valid alias slug (^[a-z0-9][a-z0-9_-]{0,63}$).';
                }
                $subjectTpl = self::cleanSingleLine(
                    (string) ($actionRaw['subject_template'] ?? '[{{host}}] New {{form_id}} submission'),
                    200
                );
                $replyToField = is_string($actionRaw['reply_to_field'] ?? null)
                    ? strtolower(trim($actionRaw['reply_to_field']))
                    : '';
                if ($replyToField !== '' && !isset($seenFieldNames[$replyToField])) {
                    $errors[] = $aPrefix . '.reply_to_field references unknown field "' . $replyToField . '".';
                }
                $normalizedActions[] = [
                    'type' => 'send_email',
                    'to_alias' => $toAlias,
                    'subject_template' => $subjectTpl !== '' ? $subjectTpl : '[{{host}}] New submission',
                    'reply_to_field' => $replyToField,
                ];
            } elseif ($aType === 'webhook') {
                if (isset($actionRaw['url']) || isset($actionRaw['headers'])) {
                    $errors[] = $aPrefix . ' must use webhook_alias (raw URLs and headers are forbidden in form JSON).';
                }
                $whAlias = is_string($actionRaw['webhook_alias'] ?? null) ? strtolower(trim($actionRaw['webhook_alias'])) : '';
                if (!self::isValidSlug($whAlias)) {
                    $errors[] = $aPrefix . '.webhook_alias must be a valid alias slug (^[a-z0-9][a-z0-9_-]{0,63}$).';
                }
                $normalizedActions[] = [
                    'type' => 'webhook',
                    'webhook_alias' => $whAlias,
                    'include_meta' => array_key_exists('include_meta', $actionRaw) ? (bool) $actionRaw['include_meta'] : true,
                ];
            }
        }

        $respRaw = is_array($privateRaw['response'] ?? null) ? $privateRaw['response'] : [];
        $respMode = is_string($respRaw['mode'] ?? null) ? strtolower(trim($respRaw['mode'])) : 'json';
        if (!in_array($respMode, ['json', 'redirect'], true)) {
            $errors[] = 'private.response.mode must be "json" or "redirect".';
        }
        $successMsg = self::cleanSingleLine(
            (string) ($respRaw['success_message'] ?? 'Thank you! Your submission has been received.'),
            400
        );
        if ($successMsg === '') {
            $successMsg = 'Thank you! Your submission has been received.';
        }
        $successRedirect = is_string($respRaw['success_redirect'] ?? null) ? trim($respRaw['success_redirect']) : '';
        if ($successRedirect !== '' && !self::isSafeRelativePath($successRedirect)) {
            $errors[] = 'private.response.success_redirect must be a safe relative path starting with a single "/" (no external URLs or protocol-relative // paths).';
        }
        if ($respMode === 'redirect' && $successRedirect === '') {
            $errors[] = 'private.response.success_redirect is required when response.mode is "redirect".';
        }

        if ($errors !== []) {
            return self::fail($errors);
        }

        $normalized = [
            'schema_version' => self::SCHEMA_VERSION,
            'id' => $formId,
            'public' => [
                'title' => $title,
                'description' => $description,
                'submit_label' => $submitLabel,
                'ui' => [
                    'layout' => $layout,
                    'theme' => $theme,
                    'accent_color' => $accentColor,
                ],
                'fields' => $normalizedFields,
            ],
            'private' => [
                'rate_limit' => [
                    'max_requests' => $maxReq,
                    'window_sec' => $windowSec,
                ],
                'anti_spam' => [
                    'honeypot' => array_key_exists('honeypot', $spamRaw) ? (bool) $spamRaw['honeypot'] : true,
                    'require_token' => array_key_exists('require_token', $spamRaw) ? (bool) $spamRaw['require_token'] : true,
                    'min_submit_sec' => $minSubmitSec,
                ],
                'actions' => $normalizedActions,
                'response' => [
                    'mode' => $respMode,
                    'success_message' => $successMsg,
                    'success_redirect' => $successRedirect,
                ],
            ],
        ];

        $versionHash = substr(hash('sha256', (string) json_encode($normalized, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE)), 0, 16);
        $publicProjection = self::extractPublicProjection($normalized, $versionHash);

        return [
            'valid' => true,
            'errors' => [],
            'normalized' => $normalized,
            'public_projection' => $publicProjection,
            'version_hash' => $versionHash,
        ];
    }

    /**
     * Produces the strictly public payload safe to serve to anonymous visitors at GET /_forms/<id>.json.
     *
     * @param array<string, mixed> $normalizedSpec
     * @return array<string, mixed>
     */
    public static function extractPublicProjection(array $normalizedSpec, ?string $versionHash = null): array
    {
        $hash = $versionHash ?? substr(
            hash('sha256', (string) json_encode($normalizedSpec, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE)),
            0,
            16
        );
        $antiSpam = is_array($normalizedSpec['private']['anti_spam'] ?? null)
            ? $normalizedSpec['private']['anti_spam']
            : [];

        return [
            'schema_version' => (string) ($normalizedSpec['schema_version'] ?? self::SCHEMA_VERSION),
            'id' => (string) ($normalizedSpec['id'] ?? ''),
            'version_hash' => $hash,
            'public' => $normalizedSpec['public'] ?? [],
            'runtime' => [
                'honeypot' => (bool) ($antiSpam['honeypot'] ?? true),
                'require_token' => (bool) ($antiSpam['require_token'] ?? true),
            ],
        ];
    }

    /**
     * Evaluates a declarative visible_when condition against submitted field values.
     *
     * @param array<string, mixed>|null $condition
     * @param array<string, mixed> $values
     */
    public static function evaluateCondition(?array $condition, array $values): bool
    {
        if ($condition === null) {
            return true;
        }

        $field = (string) ($condition['field'] ?? '');
        $op = (string) ($condition['op'] ?? '');
        $actual = $values[$field] ?? null;
        $actualStr = is_bool($actual) ? ($actual ? 'true' : 'false') : trim((string) ($actual ?? ''));

        return match ($op) {
            'eq' => $actualStr === (is_bool($condition['value'] ?? null)
                ? (($condition['value'] ?? false) ? 'true' : 'false')
                : trim((string) ($condition['value'] ?? ''))),
            'neq' => $actualStr !== (is_bool($condition['value'] ?? null)
                ? (($condition['value'] ?? false) ? 'true' : 'false')
                : trim((string) ($condition['value'] ?? ''))),
            'in' => is_array($condition['value'] ?? null) && in_array($actualStr, array_map('strval', $condition['value']), true),
            'not_empty' => $actualStr !== '' && $actualStr !== 'false',
            'empty' => $actualStr === '' || $actualStr === 'false',
            default => true,
        };
    }

    /**
     * Validates end-user submitted data against a normalized Form Specification.
     *
     * @param array<string, mixed> $normalizedSpec
     * @param array<string, mixed> $rawPayload
     * @return array{valid: bool, errors: array<string, string>, values: array<string, mixed>}
     */
    public static function validateSubmission(array $normalizedSpec, array $rawPayload): array
    {
        $fields = is_array($normalizedSpec['public']['fields'] ?? null) ? $normalizedSpec['public']['fields'] : [];
        $preliminary = [];

        foreach ($fields as $field) {
            $name = (string) ($field['name'] ?? '');
            $type = (string) ($field['type'] ?? 'text');
            $raw = $rawPayload[$name] ?? null;

            if ($type === 'checkbox') {
                $preliminary[$name] = self::toBool($raw);
            } elseif (is_scalar($raw)) {
                $preliminary[$name] = trim((string) $raw);
            } else {
                $preliminary[$name] = '';
            }
        }

        $errors = [];
        $cleanValues = [];

        foreach ($fields as $field) {
            $name = (string) ($field['name'] ?? '');
            $type = (string) ($field['type'] ?? 'text');
            $label = (string) ($field['label'] ?? $name);
            $required = (bool) ($field['required'] ?? false);
            $visibleWhen = is_array($field['visible_when'] ?? null) ? $field['visible_when'] : null;

            if (!self::evaluateCondition($visibleWhen, $preliminary)) {
                continue;
            }

            if ($type === 'checkbox') {
                $boolVal = (bool) ($preliminary[$name] ?? false);
                if ($required && !$boolVal) {
                    $errors[$name] = sprintf('%s is required.', $label);
                }
                $cleanValues[$name] = $boolVal;
                continue;
            }

            $val = (string) ($preliminary[$name] ?? '');
            if (str_contains($val, "\0")) {
                $errors[$name] = sprintf('%s contains invalid control characters.', $label);
                continue;
            }

            if ($val === '') {
                if ($required) {
                    $errors[$name] = sprintf('%s is required.', $label);
                } else {
                    $cleanValues[$name] = '';
                }
                continue;
            }

            $len = mb_strlen($val, 'UTF-8');
            $maxLen = isset($field['max_length']) ? (int) $field['max_length'] : ($type === 'textarea' ? 5000 : 500);
            if ($len > $maxLen) {
                $errors[$name] = sprintf('%s must be at most %d characters.', $label, $maxLen);
                continue;
            }
            if (isset($field['min_length']) && $len < (int) $field['min_length']) {
                $errors[$name] = sprintf('%s must be at least %d characters.', $label, (int) $field['min_length']);
                continue;
            }

            if ($type === 'email') {
                if (filter_var($val, FILTER_VALIDATE_EMAIL) === false || preg_match('/[\r\n]/', $val) === 1) {
                    $errors[$name] = sprintf('%s must be a valid email address.', $label);
                    continue;
                }
                $val = strtolower($val);
            } elseif ($type === 'url') {
                $parsed = parse_url($val);
                $scheme = strtolower((string) ($parsed['scheme'] ?? ''));
                if (filter_var($val, FILTER_VALIDATE_URL) === false || !in_array($scheme, ['http', 'https'], true)) {
                    $errors[$name] = sprintf('%s must be a valid http:// or https:// URL.', $label);
                    continue;
                }
            } elseif ($type === 'number') {
                if (!is_numeric($val)) {
                    $errors[$name] = sprintf('%s must be a valid number.', $label);
                    continue;
                }
                $num = (float) $val;
                if (isset($field['min']) && $num < (float) $field['min']) {
                    $errors[$name] = sprintf('%s must be at least %s.', $label, (string) $field['min']);
                    continue;
                }
                if (isset($field['max']) && $num > (float) $field['max']) {
                    $errors[$name] = sprintf('%s must be at most %s.', $label, (string) $field['max']);
                    continue;
                }
                $cleanValues[$name] = $num;
                continue;
            } elseif ($type === 'date') {
                if (preg_match('/^\d{4}-\d{2}-\d{2}$/', $val) !== 1) {
                    $errors[$name] = sprintf('%s must use YYYY-MM-DD format.', $label);
                    continue;
                }
            } elseif ($type === 'tel') {
                if (preg_match('/^[0-9+\-().\s]{5,32}$/', $val) !== 1) {
                    $errors[$name] = sprintf('%s must be a valid phone number.', $label);
                    continue;
                }
            } elseif (in_array($type, ['select', 'radio'], true)) {
                $allowedOpts = array_map(
                    static fn(array $o): string => (string) ($o['value'] ?? ''),
                    is_array($field['options'] ?? null) ? $field['options'] : []
                );
                if (!in_array($val, $allowedOpts, true)) {
                    $errors[$name] = sprintf('%s contains an unsupported selection.', $label);
                    continue;
                }
            }

            if (isset($field['pattern']) && is_string($field['pattern']) && $field['pattern'] !== '') {
                $regex = '/' . str_replace('/', '\\/', $field['pattern']) . '/u';
                if (@preg_match($regex, $val) !== 1) {
                    $errors[$name] = sprintf('%s does not match the required format.', $label);
                    continue;
                }
            }

            $cleanValues[$name] = $val;
        }

        return [
            'valid' => $errors === [],
            'errors' => $errors,
            'values' => $cleanValues,
        ];
    }

    /**
     * Safely interpolates {{placeholder}} variables into a single-line subject/text template.
     *
     * @param array<string, mixed> $context
     */
    public static function renderTemplate(string $template, array $context, int $maxLength = 200): string
    {
        $rendered = preg_replace_callback('/\{\{\s*([a-z0-9_]+)\s*\}\}/i', static function (array $m) use ($context): string {
            $key = strtolower($m[1]);
            if (!array_key_exists($key, $context)) {
                return '';
            }
            $val = $context[$key];
            if (is_bool($val)) {
                return $val ? 'Yes' : 'No';
            }
            if (is_scalar($val)) {
                return self::cleanSingleLine((string) $val, 120);
            }
            return '';
        }, $template);

        return self::cleanSingleLine(is_string($rendered) ? $rendered : $template, $maxLength);
    }

    public static function isValidSlug(string $value): bool
    {
        return preg_match('/^[a-z0-9][a-z0-9_-]{0,63}$/', $value) === 1;
    }

    public static function isValidFieldName(string $value): bool
    {
        return preg_match('/^[a-z][a-z0-9_]{0,63}$/', $value) === 1;
    }

    public static function isSafeRelativePath(string $path): bool
    {
        if ($path === '' || strlen($path) > 256) {
            return false;
        }
        if (!str_starts_with($path, '/') || str_starts_with($path, '//') || str_starts_with($path, '/\\')) {
            return false;
        }
        if (preg_match('/[\x00-\x1F\x7F\s]/', $path) === 1) {
            return false;
        }
        return true;
    }

    /**
     * Returns the formal schema metadata and starter template for AI agents & the Form Builder.
     *
     * @return array<string, mixed>
     */
    public static function getSchemaMetadata(): array
    {
        return [
            'schema_version' => self::SCHEMA_VERSION,
            'zip_convention_path' => '.papihost/forms/<form_id>.json',
            'proxy_convention_path' => '/.papihost/forms/<form_id>.json',
            'embed_snippet_template' => "<papihost-form id=\"<form_id>\"></papihost-form>\n<script defer src=\"/_forms/runtime.js\"></script>",
            'max_json_bytes' => self::MAX_JSON_BYTES,
            'max_fields' => self::MAX_FIELDS,
            'max_actions' => self::MAX_ACTIONS,
            'field_types' => self::ALLOWED_FIELD_TYPES,
            'condition_operators' => self::ALLOWED_OPERATORS,
            'action_types' => self::ALLOWED_ACTION_TYPES,
            'starter_template' => [
                'schema_version' => self::SCHEMA_VERSION,
                'id' => 'contact',
                'public' => [
                    'title' => 'Contact Us',
                    'description' => 'Send us a message and we will get back to you shortly.',
                    'submit_label' => 'Send Message',
                    'ui' => [
                        'layout' => 'stacked',
                        'theme' => 'inherit',
                        'accent_color' => '#2563eb',
                    ],
                    'fields' => [
                        [
                            'name' => 'full_name',
                            'type' => 'text',
                            'label' => 'Full Name',
                            'placeholder' => 'Ada Lovelace',
                            'required' => true,
                            'min_length' => 2,
                            'max_length' => 120,
                        ],
                        [
                            'name' => 'email',
                            'type' => 'email',
                            'label' => 'Work Email',
                            'placeholder' => 'ada@example.com',
                            'required' => true,
                            'max_length' => 254,
                        ],
                        [
                            'name' => 'message',
                            'type' => 'textarea',
                            'label' => 'Message',
                            'placeholder' => 'How can we help?',
                            'required' => true,
                            'min_length' => 10,
                            'max_length' => 2000,
                            'rows' => 4,
                        ],
                    ],
                ],
                'private' => [
                    'rate_limit' => ['max_requests' => 5, 'window_sec' => 300],
                    'anti_spam' => ['honeypot' => true, 'require_token' => true, 'min_submit_sec' => 2],
                    'actions' => [
                        ['type' => 'save_db', 'collection' => 'contact'],
                        [
                            'type' => 'send_email',
                            'to_alias' => 'support',
                            'subject_template' => '[{{host}}] New contact from {{full_name}}',
                            'reply_to_field' => 'email',
                        ],
                    ],
                    'response' => [
                        'mode' => 'json',
                        'success_message' => 'Thank you! Your message has been received.',
                        'success_redirect' => '',
                    ],
                ],
            ],
        ];
    }

    private static function toBool(mixed $raw): bool
    {
        if (is_bool($raw)) {
            return $raw;
        }
        if (is_int($raw) || is_float($raw)) {
            return $raw !== 0 && $raw !== 0.0;
        }
        if (is_string($raw)) {
            return in_array(strtolower(trim($raw)), ['1', 'true', 'yes', 'on'], true);
        }
        return false;
    }

    private static function cleanSingleLine(string $raw, int $maxLength): string
    {
        $cleaned = preg_replace('/[\r\n\0\x00-\x1F\x7F]+/', ' ', $raw);
        $collapsed = preg_replace('/\s+/', ' ', is_string($cleaned) ? $cleaned : '');
        return mb_substr(trim(is_string($collapsed) ? $collapsed : ''), 0, $maxLength, 'UTF-8');
    }

    private static function cleanMultiLine(string $raw, int $maxLength): string
    {
        $normalized = str_replace(["\r\n", "\r"], "\n", $raw);
        $cleaned = preg_replace('/[\0\x00-\x08\x0B\x0C\x0E-\x1F\x7F]+/', '', $normalized);
        return mb_substr(trim(is_string($cleaned) ? $cleaned : ''), 0, $maxLength, 'UTF-8');
    }

    /**
     * @param string[] $errors
     * @return array{valid: false, errors: string[], normalized: null, public_projection: null, version_hash: null}
     */
    private static function fail(array $errors): array
    {
        return [
            'valid' => false,
            'errors' => $errors,
            'normalized' => null,
            'public_projection' => null,
            'version_hash' => null,
        ];
    }
}
