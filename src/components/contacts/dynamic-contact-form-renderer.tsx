'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { AlertCircle, CheckCircle2, ExternalLink, Loader2 } from 'lucide-react';
import { BizVoxaLogo } from '@/components/bizvoxa/bizvoxa-logo';
import { AdminModal } from '@/components/bizvoxa/super-admin/admin-ui';
import {
  safeHexColor,
  safeRedirectUrl,
  validateContactFormSubmission,
  type ContactFormAppearance,
  type ContactFormField,
  type ContactFormThankYou,
} from '@/lib/contacts/public-forms';

interface ThankYouModalPayload {
  thankYou: ContactFormThankYou;
  summary?: Record<string, string>;
}

/**
 * Unified Dynamic Contact Form Renderer.
 * Reused identically for:
 *   - Public visitor submissions at `/form/[slug]` (`mode="live"`)
 *   - Instant WYSIWYG preview inside Tenant & Admin Form Builders (`mode="preview"`)
 */
export function DynamicContactFormRenderer({
  slug,
  tenantName,
  fields,
  appearance,
  previewThankYou,
  mode = 'live',
}: {
  slug?: string;
  tenantName: string;
  fields: ContactFormField[];
  appearance: ContactFormAppearance;
  previewThankYou?: ContactFormThankYou;
  mode?: 'live' | 'preview';
}) {
  const [values, setValues] = useState<Record<string, string | boolean | string[]>>({});
  const [consent, setConsent] = useState(false);
  const [website, setWebsite] = useState('');
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [thankYouModal, setThankYouModal] = useState<ThankYouModalPayload | null>(null);
  const [countdown, setCountdown] = useState<number | null>(null);
  const inFlightRef = useRef(false);

  const accent = safeHexColor(appearance.accentColor, '#006B5C');

  useEffect(() => {
    if (!thankYouModal || mode !== 'live') return;
    const redir = safeRedirectUrl(thankYouModal.thankYou.redirectUrl);
    const secs = thankYouModal.thankYou.autoRedirectSeconds;
    if (!redir || !secs || secs <= 0) return;

    setCountdown(secs);
    const timer = window.setInterval(() => {
      setCountdown((prev) => {
        if (prev === null) return null;
        if (prev <= 1) {
          window.clearInterval(timer);
          window.location.assign(redir);
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => window.clearInterval(timer);
  }, [thankYouModal, mode]);

  function setValue(key: string, val: string | boolean | string[]) {
    setValues((prev) => ({ ...prev, [key]: val }));
    setFieldErrors((prev) => {
      if (!prev[key]) return prev;
      const copy = { ...prev };
      delete copy[key];
      return copy;
    });
  }

  function toggleCheckboxOption(key: string, opt: string, checked: boolean) {
    setValues((prev) => {
      const current = Array.isArray(prev[key]) ? (prev[key] as string[]) : [];
      const next = checked ? Array.from(new Set([...current, opt])) : current.filter((x) => x !== opt);
      return { ...prev, [key]: next };
    });
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (inFlightRef.current) return;
    setFormError('');

    const preCheck = validateContactFormSubmission(fields, values);
    if (!preCheck.ok) {
      setFieldErrors(preCheck.errors);
      setFormError(Object.values(preCheck.errors)[0] ?? 'Please review the highlighted fields.');
      return;
    }

    if (appearance.showConsent && !consent) {
      setFormError('Please check the consent box before submitting.');
      return;
    }

    if (mode === 'preview') {
      const fallbackTy: ContactFormThankYou = previewThankYou ?? {
        title: 'Thank You!',
        message: 'Preview mode — no live contact was saved.',
        buttonLabel: 'Close',
        redirectUrl: '',
        showSummary: true,
        autoRedirectSeconds: 0,
      };
      setThankYouModal({ thankYou: fallbackTy, summary: fallbackTy.showSummary ? preCheck.snapshot : undefined });
      return;
    }

    if (!slug) {
      setFormError('Missing form URL identifier.');
      return;
    }

    inFlightRef.current = true;
    setSubmitting(true);
    try {
      const res = await fetch(`/api/public/form/${encodeURIComponent(slug)}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ values, consent, website }),
      });
      const body = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        fieldErrors?: Record<string, string>;
        thankYou?: ContactFormThankYou;
        summary?: Record<string, string>;
      };

      if (!res.ok || !body.ok) {
        if (body.fieldErrors) setFieldErrors(body.fieldErrors);
        setFormError(body.error ?? `Could not submit form (HTTP ${res.status}).`);
        return;
      }

      // Reset all fields strictly after confirmed 2xx persistence.
      setValues({});
      setConsent(false);
      setWebsite('');
      setFieldErrors({});
      setFormError('');
      setThankYouModal({
        thankYou: body.thankYou ?? {
          title: 'Thank You!',
          message: 'Your details have been received.',
          buttonLabel: 'Close',
          redirectUrl: '',
          showSummary: false,
          autoRedirectSeconds: 0,
        },
        summary: body.summary,
      });
    } catch {
      setFormError('Network error. Your answers have been kept — please try again.');
    } finally {
      inFlightRef.current = false;
      setSubmitting(false);
    }
  }

  const headerBlock = (
    <div className={appearance.layout === 'split' ? 'space-y-4 lg:pr-6' : 'space-y-2'}>
      <p className="text-xs font-bold uppercase tracking-wider" style={{ color: accent }}>
        {tenantName}
      </p>
      <h1 className={appearance.layout === 'compact' ? 'text-xl font-extrabold text-[#101828]' : 'text-2xl font-extrabold tracking-tight text-[#101828] sm:text-3xl'}>
        {appearance.title || `Contact ${tenantName}`}
      </h1>
      {appearance.subtitle && (
        <p className="text-sm leading-6 text-[#475467]">{appearance.subtitle}</p>
      )}
      {appearance.layout === 'split' && (
        <div className="hidden rounded-xl border border-border bg-muted/40 p-4 text-xs text-[#475467] lg:block">
          <p className="font-semibold text-[#101828]">Fast, direct response</p>
          <p className="mt-1">Your details are routed directly into {tenantName}&apos;s workspace with instant confirmation.</p>
        </div>
      )}
    </div>
  );

  const formBlock = (
    <form onSubmit={(e) => void handleSubmit(e)} noValidate className="space-y-4">
      <input
        type="text"
        name="website"
        value={website}
        onChange={(e) => setWebsite(e.target.value)}
        tabIndex={-1}
        autoComplete="off"
        className="hidden"
        aria-hidden="true"
      />

      <div className="grid gap-4 sm:grid-cols-2">
        {fields.map((field) => {
          const spanCls = field.width === 'half' ? 'sm:col-span-1' : 'sm:col-span-2';
          const err = fieldErrors[field.key];
          const val = values[field.key];
          const inputId = `dyn-field-${mode}-${field.id}`;
          const baseInputCls = `mt-1 w-full rounded-lg border bg-card px-3 py-2 text-sm text-[#101828] focus-visible:outline-2 disabled:opacity-60 ${
            err ? 'border-[#BA1A1A] focus-visible:outline-[#BA1A1A]' : 'border-input focus-visible:outline-[#006B5C]'
          }`;

          return (
            <div key={field.id} className={spanCls}>
              {field.type !== 'checkbox' || field.options.length > 0 ? (
                <label htmlFor={inputId} className="block text-sm font-semibold text-[#101828]">
                  {field.label}
                  {field.required && <span className="ml-0.5 text-[#BA1A1A]">*</span>}
                </label>
              ) : null}

              {field.description && field.type !== 'checkbox' && (
                <p className="mt-0.5 text-xs text-[#667085]">{field.description}</p>
              )}

              {field.type === 'textarea' && (
                <textarea
                  id={inputId}
                  rows={3}
                  disabled={submitting}
                  placeholder={field.placeholder}
                  value={typeof val === 'string' ? val : ''}
                  onChange={(e) => setValue(field.key, e.target.value)}
                  className={baseInputCls}
                />
              )}

              {(field.type === 'text' || field.type === 'email' || field.type === 'phone' || field.type === 'number' || field.type === 'date') && (
                <input
                  id={inputId}
                  type={field.type === 'phone' ? 'tel' : field.type}
                  disabled={submitting}
                  placeholder={field.placeholder}
                  min={field.type === 'number' ? field.validation.min : undefined}
                  max={field.type === 'number' ? field.validation.max : undefined}
                  value={typeof val === 'string' ? val : ''}
                  onChange={(e) => setValue(field.key, e.target.value)}
                  className={baseInputCls}
                />
              )}

              {field.type === 'dropdown' && (
                <select
                  id={inputId}
                  disabled={submitting}
                  value={typeof val === 'string' ? val : ''}
                  onChange={(e) => setValue(field.key, e.target.value)}
                  className={baseInputCls}
                >
                  <option value="">{field.placeholder || 'Select an option...'}</option>
                  {field.options.map((opt) => (
                    <option key={opt} value={opt}>
                      {opt}
                    </option>
                  ))}
                </select>
              )}

              {field.type === 'radio' && (
                <div className="mt-2 flex flex-wrap gap-2">
                  {field.options.map((opt) => {
                    const checked = val === opt;
                    return (
                      <label
                        key={opt}
                        className={`inline-flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-1.5 text-xs font-medium ${
                          checked ? 'border-[#006B5C] bg-[#E6F4EE]/70 text-[#00382E]' : 'border-input bg-card text-[#101828]'
                        }`}
                      >
                        <input
                          type="radio"
                          name={inputId}
                          value={opt}
                          checked={checked}
                          disabled={submitting}
                          onChange={() => setValue(field.key, opt)}
                          className="accent-[#006B5C]"
                        />
                        {opt}
                      </label>
                    );
                  })}
                </div>
              )}

              {field.type === 'checkbox' && field.options.length > 0 && (
                <div className="mt-2 flex flex-wrap gap-2">
                  {field.options.map((opt) => {
                    const selectedArr = Array.isArray(val) ? val : [];
                    const checked = selectedArr.includes(opt);
                    return (
                      <label
                        key={opt}
                        className={`inline-flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-1.5 text-xs font-medium ${
                          checked ? 'border-[#006B5C] bg-[#E6F4EE]/70 text-[#00382E]' : 'border-input bg-card text-[#101828]'
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          disabled={submitting}
                          onChange={(e) => toggleCheckboxOption(field.key, opt, e.target.checked)}
                          className="h-3.5 w-3.5 accent-[#006B5C]"
                        />
                        {opt}
                      </label>
                    );
                  })}
                </div>
              )}

              {field.type === 'checkbox' && field.options.length === 0 && (
                <label className="flex items-start gap-2.5 text-sm text-[#101828]">
                  <input
                    id={inputId}
                    type="checkbox"
                    checked={val === true}
                    disabled={submitting}
                    onChange={(e) => setValue(field.key, e.target.checked)}
                    className="mt-0.5 h-4 w-4 accent-[#006B5C]"
                  />
                  <span>
                    <span className="font-semibold">
                      {field.label}
                      {field.required && <span className="ml-0.5 text-[#BA1A1A]">*</span>}
                    </span>
                    {field.description && <span className="block text-xs text-[#667085]">{field.description}</span>}
                  </span>
                </label>
              )}

              {err && <p className="mt-1 text-xs font-medium text-[#BA1A1A]">{err}</p>}
            </div>
          );
        })}
      </div>

      {appearance.showConsent && (
        <label className="flex items-start gap-2.5 pt-1 text-xs text-[#475467]">
          <input
            type="checkbox"
            checked={consent}
            disabled={submitting}
            onChange={(e) => setConsent(e.target.checked)}
            className="mt-0.5 h-4 w-4 accent-[#006B5C]"
          />
          <span>{appearance.consentText}</span>
        </label>
      )}

      {formError && (
        <div role="alert" className="flex items-start gap-2 rounded-lg border border-[#BA1A1A]/30 bg-[#FFEDEA] p-3 text-xs font-medium text-[#410002]">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{formError}</span>
        </div>
      )}

      <button
        type="submit"
        disabled={submitting}
        aria-busy={submitting}
        style={{ backgroundColor: accent }}
        className="inline-flex w-full items-center justify-center gap-2 rounded-lg px-5 py-2.5 text-sm font-semibold text-white shadow-xs transition hover:opacity-95 disabled:opacity-60 sm:w-auto"
      >
        {submitting && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
        {submitting ? 'Submitting...' : mode === 'preview' ? `${appearance.submitLabel} (Preview)` : appearance.submitLabel}
      </button>
    </form>
  );

  const safeModalRedirect = thankYouModal ? safeRedirectUrl(thankYouModal.thankYou.redirectUrl) : '';

  return (
    <>
      <div
        className={`rounded-2xl border border-border bg-card shadow-sm ${
          appearance.layout === 'compact' ? 'mx-auto max-w-lg p-5' : 'p-6 sm:p-8'
        }`}
        style={{ borderTopWidth: 4, borderTopColor: accent }}
      >
        {appearance.layout === 'split' ? (
          <div className="grid gap-8 lg:grid-cols-12">
            <div className="lg:col-span-5">{headerBlock}</div>
            <div className="lg:col-span-7">{formBlock}</div>
          </div>
        ) : (
          <div className="space-y-6">
            {headerBlock}
            {formBlock}
          </div>
        )}

        {appearance.showBizVoxaBadge && (
          <div className="mt-6 flex items-center justify-center gap-2 border-t border-border pt-4 text-[11px] text-muted-foreground">
            <BizVoxaLogo variant="icon" className="h-4 w-4" />
            <span>Powered by BizVoxa</span>
          </div>
        )}
      </div>

      <AdminModal
        open={Boolean(thankYouModal)}
        onClose={() => {
          setThankYouModal(null);
          setCountdown(null);
        }}
        title={thankYouModal?.thankYou.title ?? 'Thank You!'}
        subtitle={mode === 'preview' ? 'Live preview of your Thank-You popup' : undefined}
        icon={<CheckCircle2 className="h-5 w-5" style={{ color: accent }} aria-hidden="true" />}
        size="sm"
        footer={
          <>
            <button
              type="button"
              onClick={() => {
                setThankYouModal(null);
                setCountdown(null);
              }}
              className="rounded-lg border border-border bg-card px-4 py-2 text-sm font-semibold text-foreground hover:bg-muted"
            >
              {safeModalRedirect ? 'Close' : thankYouModal?.thankYou.buttonLabel || 'Close'}
            </button>
            {safeModalRedirect && (
              <a
                href={safeModalRedirect}
                style={{ backgroundColor: accent }}
                className="inline-flex items-center justify-center gap-1.5 rounded-lg px-4 py-2 text-sm font-semibold text-white hover:opacity-95"
              >
                {thankYouModal?.thankYou.buttonLabel || 'Continue'}
                <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
              </a>
            )}
          </>
        }
      >
        {thankYouModal && (
          <div className="space-y-4">
            <div className="rounded-xl border border-[#006B5C]/25 bg-[#E6F4EE] p-4 text-sm text-[#00382E]">
              <p className="font-medium leading-6">{thankYouModal.thankYou.message}</p>
            </div>
            {thankYouModal.thankYou.showSummary && thankYouModal.summary && Object.keys(thankYouModal.summary).length > 0 && (
              <dl className="divide-y divide-border rounded-xl border border-border bg-muted/30 text-xs">
                {Object.entries(thankYouModal.summary)
                  .filter(([, v]) => Boolean(v))
                  .slice(0, 8)
                  .map(([k, v]) => (
                    <div key={k} className="flex items-start justify-between gap-3 px-3.5 py-2">
                      <dt className="text-muted-foreground">{k}</dt>
                      <dd className="max-w-[60%] break-words text-right font-semibold text-foreground">{v}</dd>
                    </div>
                  ))}
              </dl>
            )}
            {countdown !== null && countdown > 0 && safeModalRedirect && (
              <p className="text-center text-xs text-muted-foreground">
                Redirecting in <span className="font-mono font-bold text-foreground">{countdown}s</span>...
              </p>
            )}
          </div>
        )}
      </AdminModal>
    </>
  );
}
