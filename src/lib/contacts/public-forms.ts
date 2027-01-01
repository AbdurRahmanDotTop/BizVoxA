/**
 * Shared Public Contact Form Schema, Validation & Defaults.
 * 100% browser-safe (Zod + pure TypeScript only — zero server imports).
 * Reused identically across:
 *   - Tenant Form Builder on `/contacts`
 *   - Super Admin Contact Forms CRUD panel on `/admin?tab=contact-forms`
 *   - Public dynamic form renderer on `/form/[slug]`
 *   - Public & Admin API routes
 */

import { z } from 'zod';

export const CONTACT_FORM_FIELD_TYPES = [
  'text',
  'email',
  'phone',
  'textarea',
  'number',
  'date',
  'dropdown',
  'radio',
  'checkbox',
] as const;
export type ContactFormFieldType = (typeof CONTACT_FORM_FIELD_TYPES)[number];

export const CONTACT_FORM_FIELD_MAP_TARGETS = [
  'name',
  'email',
  'phone',
  'company',
  'custom',
] as const;
export type ContactFormFieldMapTarget = (typeof CONTACT_FORM_FIELD_MAP_TARGETS)[number];

export const DUPLICATE_STRATEGIES = [
  'update_existing',
  'fill_empty_only',
  'keep_existing',
] as const;
export type DuplicateStrategy = (typeof DUPLICATE_STRATEGIES)[number];

export const SUBMISSION_STATUSES = ['received', 'reviewed', 'archived', 'spam'] as const;
export type SubmissionStatus = (typeof SUBMISSION_STATUSES)[number];

export const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
export const FORM_SLUG_RE = /^[a-z0-9][a-z0-9-]{1,78}[a-z0-9]$/;

export function safeHexColor(raw: unknown, fallback = '#006B5C'): string {
  return typeof raw === 'string' && HEX_COLOR_RE.test(raw.trim()) ? raw.trim() : fallback;
}

/**
 * Only allows http(s) URLs or single-slash relative app paths.
 * Blocks `javascript:`, `data:`, `vbscript:`, protocol-relative `//evil.com`.
 */
export function safeRedirectUrl(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) {
    return trimmed.slice(0, 500);
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString().slice(0, 500);
    }
    return '';
  } catch {
    return '';
  }
}

export function slugifyFormSlug(raw: string): string {
  const cleaned = raw
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 72);
  if (cleaned.length >= 3) return cleaned;
  return `${cleaned || 'form'}-contact`.slice(0, 72);
}

export const FieldValidationSchema = z
  .object({
    min: z.number().finite().optional(),
    max: z.number().finite().optional(),
    minLength: z.number().int().min(0).max(5000).optional(),
    maxLength: z.number().int().min(1).max(5000).optional(),
    pattern: z.string().max(180).optional(),
    patternMessage: z.string().max(200).optional(),
  })
  .default({});

export const ContactFormFieldSchema = z.object({
  id: z.string().trim().min(1).max(80),
  key: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .regex(/^[a-zA-Z0-9_]+$/, 'Field key may contain letters, numbers, and underscores only'),
  label: z.string().trim().min(1, 'Field label is required').max(120),
  type: z.enum(CONTACT_FORM_FIELD_TYPES),
  placeholder: z.string().trim().max(200).default(''),
  description: z.string().trim().max(300).default(''),
  required: z.boolean().default(false),
  width: z.enum(['full', 'half']).default('full'),
  options: z.array(z.string().trim().min(1).max(120)).max(50).default([]),
  validation: FieldValidationSchema,
  mapTo: z.enum(CONTACT_FORM_FIELD_MAP_TARGETS).default('custom'),
  customFieldId: z.string().uuid().optional().nullable(),
});
export type ContactFormField = z.infer<typeof ContactFormFieldSchema>;

export const ContactFormAppearanceSchema = z.object({
  title: z.string().trim().max(140).default('Contact Us'),
  subtitle: z.string().trim().max(400).default('Share your details and our team will get back to you shortly.'),
  submitLabel: z.string().trim().min(1).max(60).default('Submit'),
  accentColor: z.string().regex(HEX_COLOR_RE).default('#006B5C'),
  layout: z.enum(['card', 'split', 'compact']).default('card'),
  showConsent: z.boolean().default(true),
  consentText: z
    .string()
    .trim()
    .max(400)
    .default('I agree to be contacted regarding my inquiry and consent to data processing.'),
  showBizVoxaBadge: z.boolean().default(true),
});
export type ContactFormAppearance = z.infer<typeof ContactFormAppearanceSchema>;

export const ContactFormThankYouSchema = z.object({
  title: z.string().trim().min(1).max(140).default('Thank You!'),
  message: z
    .string()
    .trim()
    .min(1)
    .max(600)
    .default('Your details have been received successfully. Our team will reach out to you soon.'),
  buttonLabel: z.string().trim().max(60).default('Close'),
  redirectUrl: z
    .string()
    .trim()
    .max(500)
    .default('')
    .refine((v) => !v || Boolean(safeRedirectUrl(v)), {
      message: 'Redirect URL must be a valid https://, http://, or relative /path URL.',
    }),
  showSummary: z.boolean().default(true),
  autoRedirectSeconds: z.number().int().min(0).max(60).default(0),
});
export type ContactFormThankYou = z.infer<typeof ContactFormThankYouSchema>;

export const ContactFormPayloadSchema = z.object({
  name: z.string().trim().min(2, 'Form name is required').max(120),
  slug: z.string().trim().min(3).max(80).regex(FORM_SLUG_RE, 'Use lowercase letters, numbers, and hyphens only').optional(),
  description: z.string().trim().max(400).optional().nullable(),
  isActive: z.boolean().default(true),
  fields: z.array(ContactFormFieldSchema).min(1, 'Add at least one form field').max(60),
  appearance: ContactFormAppearanceSchema.default(() => ({
    title: 'Contact Us',
    subtitle: 'Share your details and our team will get back to you shortly.',
    submitLabel: 'Submit',
    accentColor: '#006B5C',
    layout: 'card' as const,
    showConsent: true,
    consentText: 'I agree to be contacted regarding my inquiry and consent to data processing.',
    showBizVoxaBadge: true,
  })),
  thankYou: ContactFormThankYouSchema.default(() => ({
    title: 'Thank You!',
    message: 'Your details have been received successfully. Our team will reach out to you soon.',
    buttonLabel: 'Close',
    redirectUrl: '',
    showSummary: true,
    autoRedirectSeconds: 0,
  })),
  autoTagIds: z.array(z.string().uuid()).max(30).default([]),
  autoTagNames: z.array(z.string().trim().min(1).max(60)).max(30).default([]),
  duplicateStrategy: z.enum(DUPLICATE_STRATEGIES).default('update_existing'),
});

export const DEFAULT_CONTACT_FORM_FIELDS: ContactFormField[] = [
  {
    id: 'f-name',
    key: 'full_name',
    label: 'Full Name',
    type: 'text',
    placeholder: 'Enter your full name',
    description: '',
    required: true,
    width: 'half',
    options: [],
    validation: { minLength: 2, maxLength: 120 },
    mapTo: 'name',
  },
  {
    id: 'f-phone',
    key: 'phone',
    label: 'Mobile / WhatsApp Number',
    type: 'phone',
    placeholder: '+91 98000 00000',
    description: '',
    required: true,
    width: 'half',
    options: [],
    validation: {},
    mapTo: 'phone',
  },
  {
    id: 'f-email',
    key: 'email',
    label: 'Email Address',
    type: 'email',
    placeholder: 'you@example.com',
    description: '',
    required: false,
    width: 'half',
    options: [],
    validation: {},
    mapTo: 'email',
  },
  {
    id: 'f-company',
    key: 'company',
    label: 'Company / Business',
    type: 'text',
    placeholder: 'Your business name',
    description: '',
    required: false,
    width: 'half',
    options: [],
    validation: { maxLength: 160 },
    mapTo: 'company',
  },
  {
    id: 'f-message',
    key: 'message',
    label: 'How can we help you?',
    type: 'textarea',
    placeholder: 'Tell us about your requirement...',
    description: '',
    required: false,
    width: 'full',
    options: [],
    validation: { maxLength: 1500 },
    mapTo: 'custom',
  },
];

export const DEFAULT_APPEARANCE: ContactFormAppearance = {
  title: 'Get in Touch',
  subtitle: 'Fill out this quick form and our team will reach out promptly.',
  submitLabel: 'Submit Details',
  accentColor: '#006B5C',
  layout: 'card',
  showConsent: true,
  consentText: 'I agree to be contacted regarding my inquiry and consent to data processing.',
  showBizVoxaBadge: true,
};

export const DEFAULT_THANK_YOU: ContactFormThankYou = {
  title: 'Thank You!',
  message: 'Your details have been saved successfully. Our team will get back to you soon.',
  buttonLabel: 'Close',
  redirectUrl: '',
  showSummary: true,
  autoRedirectSeconds: 0,
};

export interface ContactFormRecord {
  id: string;
  tenant_id: string;
  account_id: string;
  name: string;
  slug: string;
  description: string | null;
  is_default: boolean;
  is_active: boolean;
  fields_json: ContactFormField[];
  appearance_json: ContactFormAppearance;
  thank_you_json: ContactFormThankYou;
  auto_tag_ids: string[];
  auto_tag_names: string[];
  duplicate_strategy: DuplicateStrategy;
  submission_count: number;
  created_at: string;
  updated_at: string;
  publicUrl?: string;
  tenantName?: string;
  tenantSlug?: string;
}

export function normalizeFieldKey(raw: string): string {
  const cleaned = raw
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 48);
  return cleaned || `field_${Date.now()}`;
}

export function parseAppearance(raw: unknown): ContactFormAppearance {
  const res = ContactFormAppearanceSchema.safeParse(raw ?? {});
  return res.success ? res.data : { ...DEFAULT_APPEARANCE };
}

export function parseThankYou(raw: unknown): ContactFormThankYou {
  const res = ContactFormThankYouSchema.safeParse(raw ?? {});
  return res.success ? res.data : { ...DEFAULT_THANK_YOU };
}

export function parseFields(raw: unknown): ContactFormField[] {
  const res = z.array(ContactFormFieldSchema).safeParse(raw);
  return res.success && res.data.length > 0 ? res.data : DEFAULT_CONTACT_FORM_FIELDS;
}

export interface ValidatedSubmissionResult {
  ok: boolean;
  errors: Record<string, string>;
  standard: {
    name: string;
    phone: string;
    email: string;
    company: string;
  };
  customValues: Array<{
    fieldKey: string;
    fieldLabel: string;
    fieldType: ContactFormFieldType;
    customFieldId?: string | null;
    value: string;
  }>;
  snapshot: Record<string, string>;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Validates visitor-submitted values against a tenant's dynamic field configuration.
 * Shared across client pre-flight feedback and authoritative server validation.
 */
export function validateContactFormSubmission(
  fields: readonly ContactFormField[],
  rawValues: Record<string, unknown>
): ValidatedSubmissionResult {
  const errors: Record<string, string> = {};
  const standard = { name: '', phone: '', email: '', company: '' };
  const customValues: ValidatedSubmissionResult['customValues'] = [];
  const snapshot: Record<string, string> = {};

  for (const field of fields) {
    const raw = rawValues[field.key];
    let str = '';
    if (field.type === 'checkbox') {
      if (field.options.length > 0) {
        const arr = Array.isArray(raw)
          ? raw.map((x) => String(x).trim()).filter(Boolean)
          : typeof raw === 'string' && raw.trim()
            ? raw.split(',').map((s) => s.trim()).filter(Boolean)
            : [];
        const invalidOpt = arr.find((v) => !field.options.includes(v));
        if (invalidOpt) {
          errors[field.key] = `Invalid option selected for ${field.label}.`;
          continue;
        }
        str = arr.join(', ');
      } else {
        str = raw === true || raw === 'true' || raw === 'on' || raw === 'Yes' ? 'Yes' : '';
      }
    } else {
      str = raw === null || raw === undefined ? '' : String(raw).trim();
    }

    if (field.required && !str) {
      errors[field.key] = `${field.label} is required.`;
      continue;
    }

    if (!str) {
      snapshot[field.label] = '';
      continue;
    }

    if (field.type === 'email' && !EMAIL_RE.test(str)) {
      errors[field.key] = `Enter a valid email address for ${field.label}.`;
      continue;
    }

    if (field.type === 'phone') {
      const digits = str.replace(/\D/g, '');
      if (digits.length < 7 || digits.length > 15) {
        errors[field.key] = `Enter a valid phone number for ${field.label}.`;
        continue;
      }
    }

    if (field.type === 'date' && !DATE_RE.test(str)) {
      errors[field.key] = `Use YYYY-MM-DD date format for ${field.label}.`;
      continue;
    }

    if (field.type === 'number') {
      const n = Number(str);
      if (!Number.isFinite(n)) {
        errors[field.key] = `${field.label} must be a valid number.`;
        continue;
      }
      if (field.validation.min !== undefined && n < field.validation.min) {
        errors[field.key] = `${field.label} must be at least ${field.validation.min}.`;
        continue;
      }
      if (field.validation.max !== undefined && n > field.validation.max) {
        errors[field.key] = `${field.label} must be at most ${field.validation.max}.`;
        continue;
      }
    }

    if ((field.type === 'dropdown' || field.type === 'radio') && field.options.length > 0 && !field.options.includes(str)) {
      errors[field.key] = `Please choose a valid option for ${field.label}.`;
      continue;
    }

    if (field.validation.minLength !== undefined && str.length < field.validation.minLength) {
      errors[field.key] = `${field.label} must be at least ${field.validation.minLength} characters.`;
      continue;
    }
    if (field.validation.maxLength !== undefined && str.length > field.validation.maxLength) {
      errors[field.key] = `${field.label} must be at most ${field.validation.maxLength} characters.`;
      continue;
    }

    if (field.validation.pattern) {
      // Guard against overly complex/long patterns while supporting normal regex validation.
      try {
        if (field.validation.pattern.length <= 120 && !/(\+|\*|\{)\s*\)(\+|\*|\{)/.test(field.validation.pattern)) {
          const re = new RegExp(field.validation.pattern);
          if (!re.test(str)) {
            errors[field.key] = field.validation.patternMessage || `${field.label} format is invalid.`;
            continue;
          }
        }
      } catch {
        // Ignore malformed admin regex gracefully instead of crashing visitor submit.
      }
    }

    snapshot[field.label] = str;
    if (field.mapTo === 'name') standard.name = str.slice(0, 160);
    else if (field.mapTo === 'phone') standard.phone = str.slice(0, 32);
    else if (field.mapTo === 'email') standard.email = str.toLowerCase().slice(0, 180);
    else if (field.mapTo === 'company') standard.company = str.slice(0, 160);
    else {
      customValues.push({
        fieldKey: field.key,
        fieldLabel: field.label,
        fieldType: field.type,
        customFieldId: field.customFieldId ?? null,
        value: str.slice(0, 2000),
      });
    }
  }

  return {
    ok: Object.keys(errors).length === 0,
    errors,
    standard,
    customValues,
    snapshot,
  };
}
