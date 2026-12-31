'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  QrCode,
  RefreshCw,
  ShieldCheck,
  Upload,
} from 'lucide-react';
import { BizVoxaLogo } from '@/components/bizvoxa/bizvoxa-logo';
import { CurrencySelector } from '@/components/bizvoxa/currency-selector';
import { useGlobalConfig } from '@/components/bizvoxa/global-config-provider';
import { createClient } from '@/lib/supabase/client';
import { GATEWAY_REGISTRY } from '@/lib/payments/registry';
import { buildUpiDeepLink } from '@/lib/payments/upi-qr';
import type { PaymentProvider } from '@/lib/payments/adapter';

interface ActivationData {
  activation: {
    tenantId: string;
    tenantName: string;
    emailVerified: boolean;
    paymentVerificationStatus: string;
    accountActivationStatus: string;
    rejectionReason: string | null;
    selectedPlanId: string | null;
    canAccessDashboard: boolean;
  } | null;
  userEmail: string;
  authEmailConfirmed: boolean;
  plans: Array<{ id: string; code: string; name: string; description: string; is_custom_quote: boolean; currency: string; monthly_price_minor: number | null; annual_price_minor: number | null }>;
  planPrices: Array<{ plan_id: string; currency_code: string; monthly_price_minor: number | null; annual_price_minor: number | null }>;
  paymentOptions: Array<{
    id: string;
    provider: PaymentProvider;
    environment: string;
    display_label: string;
    public_config: Record<string, unknown>;
    qrSignedUrl: string | null;
  }>;
}

export function ActivationGateClient() {
  const { selectedCurrency, formatMinor } = useGlobalConfig();
  const [data, setData] = useState<ActivationData | null>(null);
  const [planId, setPlanId] = useState('');
  const [interval, setInterval] = useState<'monthly' | 'annual'>('monthly');
  const [optionId, setOptionId] = useState('');
  const [utr, setUtr] = useState('');
  const [proofPath, setProofPath] = useState('');
  const [uploading, setUploading] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);

  const load = useCallback(async () => {
    const res = await fetch('/api/onboarding/activation', { cache: 'no-store' });
    if (res.ok) {
      const b = (await res.json()) as ActivationData;
      setData(b);
      if (b.activation?.selectedPlanId && !planId) setPlanId(b.activation.selectedPlanId);
      else if (b.plans[0] && !planId) setPlanId(b.plans[0].id);
      if (b.paymentOptions[0] && !optionId) setOptionId(b.paymentOptions[0].id);
    }
  }, [optionId, planId]);

  useEffect(() => {
    let cancelled = false;
    async function init() {
      const res = await fetch('/api/onboarding/activation', { cache: 'no-store' });
      if (!cancelled && res.ok) {
        const b = (await res.json()) as ActivationData;
        setData(b);
        if (b.activation?.selectedPlanId) setPlanId(b.activation.selectedPlanId);
        else if (b.plans[0]) setPlanId(b.plans[0].id);
        if (b.paymentOptions[0]) setOptionId(b.paymentOptions[0].id);
      }
    }
    void init();
    return () => { cancelled = true; };
  }, []);

  async function handleResendEmail() {
    if (!data?.userEmail) return;
    setFeedback(null);
    const supabase = createClient();
    const { error } = await supabase.auth.resend({
      type: 'signup',
      email: data.userEmail,
      options: { emailRedirectTo: `${window.location.origin}/auth/callback?next=${encodeURIComponent('/onboarding/activate')}` },
    });
    setFeedback(error ? error.message : `Verification email resent to ${data.userEmail}.`);
  }

  async function handleProofUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploading(true);
    setFeedback(null);
    const fd = new FormData();
    fd.append('purpose', 'activation_proof');
    fd.append('file', file);
    const res = await fetch('/api/payments/media', { method: 'POST', body: fd });
    const body = (await res.json().catch(() => ({}))) as { error?: string; path?: string };
    setUploading(false);
    if (!res.ok || !body.path) { setFeedback(body.error ?? 'Proof upload failed.'); return; }
    setProofPath(body.path);
    setFeedback('Payment proof uploaded securely (PNG/JPEG/WebP verified).');
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setFeedback(null);
    const opt = data?.paymentOptions.find((o) => o.id === optionId);
    if (!opt || !planId) { setFeedback('Select a plan and payment method.'); return; }
    const res = await fetch('/api/onboarding/activation', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        planId,
        billingInterval: interval,
        currency: selectedCurrency,
        provider: opt.provider,
        connectionId: opt.id,
        utrReference: utr || undefined,
        proofStoragePath: proofPath || undefined,
      }),
    });
    const body = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
    if (!res.ok) { setFeedback(body.error ?? 'Submission failed.'); return; }
    setFeedback(body.message ?? 'Activation payment submitted.');
    setUtr('');
    await load();
  }

  const act = data?.activation;
  const selectedOpt = data?.paymentOptions.find((o) => o.id === optionId);
  const selectedPlan = data?.plans.find((p) => p.id === planId);
  const explicitPrice = selectedPlan
    ? data?.planPrices.find((pp) => pp.plan_id === selectedPlan.id && pp.currency_code === selectedCurrency)
    : undefined;
  const priceMinor =
    interval === 'annual'
      ? (explicitPrice?.annual_price_minor ?? (selectedPlan?.currency === selectedCurrency ? selectedPlan?.annual_price_minor : null))
      : (explicitPrice?.monthly_price_minor ?? (selectedPlan?.currency === selectedCurrency ? selectedPlan?.monthly_price_minor : null));

  const isManual = selectedOpt ? GATEWAY_REGISTRY[selectedOpt.provider]?.isOffline : false;
  const upiVpa = typeof selectedOpt?.public_config?.vpa === 'string' ? selectedOpt.public_config.vpa : '';
  const payeeName = typeof selectedOpt?.public_config?.payeeName === 'string' ? selectedOpt.public_config.payeeName : 'BizVoxa';

  return (
    <div className="mx-auto max-w-4xl space-y-6 px-4 py-10 sm:px-6">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-border pb-4">
        <div className="flex items-center gap-3">
          <BizVoxaLogo variant="full" className="h-8 w-auto" />
        </div>
        <div className="flex items-center gap-2">
          <CurrencySelector compact ariaLabel="Activation pricing currency" />
          <button type="button" onClick={() => void load()} className="inline-flex items-center gap-1 rounded-lg border border-border px-3 py-1.5 text-xs hover:bg-muted">
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />Check status
          </button>
        </div>
      </div>

      {/* 5-step onboarding status tracker */}
      <div className="grid gap-3 sm:grid-cols-3">
        {[
          { label: 'Step 3 · Email Verification', ok: Boolean(act?.emailVerified), value: act?.emailVerified ? 'Verified' : 'Pending email link' },
          { label: 'Step 4 · Payment Verification', ok: act?.paymentVerificationStatus === 'verified', value: act?.paymentVerificationStatus ?? 'Loading...' },
          { label: 'Step 5 · Account Activation', ok: Boolean(act?.canAccessDashboard), value: act?.accountActivationStatus ?? 'Loading...' },
        ].map((step) => (
          <div key={step.label} className={`rounded-xl border p-4 ${step.ok ? 'border-[#006B5C]/40 bg-[#E6F4EE]/60' : 'border-border bg-card'}`}>
            <div className="flex items-center gap-2 text-xs font-semibold text-muted-foreground">
              {step.ok ? <CheckCircle2 className="h-4 w-4 text-[#006B5C]" aria-hidden="true" /> : <Clock className="h-4 w-4 text-amber-600" aria-hidden="true" />}
              {step.label}
            </div>
            <p className="mt-1.5 font-mono text-sm font-bold text-foreground">{step.value}</p>
            {step.label.includes('Email') && !act?.emailVerified && (
              <button type="button" onClick={() => void handleResendEmail()} className="mt-2 text-xs font-semibold text-[#006B5C] hover:underline">
                Resend verification email
              </button>
            )}
          </div>
        ))}
      </div>

      {act?.canAccessDashboard && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#006B5C] bg-[#E6F4EE] p-5 text-[#00382E]">
          <div className="flex items-center gap-2.5">
            <ShieldCheck className="h-5 w-5 text-[#006B5C]" aria-hidden="true" />
            <p className="text-sm font-semibold">Your email and payment are verified — your workspace is active!</p>
          </div>
          <Link href="/dashboard" className="rounded-lg bg-[#006B5C] px-4 py-2 text-sm font-semibold text-white">Open Dashboard →</Link>
        </div>
      )}

      {act?.accountActivationStatus === 'rejected' && (
        <div role="alert" className="rounded-xl border border-[#BA1A1A]/40 bg-[#FFEDE9] p-4 text-sm text-[#5D1807]">
          <p className="flex items-center gap-2 font-bold"><AlertTriangle className="h-4 w-4" aria-hidden="true" />Payment Rejected</p>
          <p className="mt-1">{act.rejectionReason ?? 'Your previous payment submission could not be verified.'}</p>
          <p className="mt-1 text-xs">Next step: Please submit a valid payment transaction reference and proof below, or contact Support@BizVoxa.Top.</p>
        </div>
      )}

      {feedback && <div role="status" className="rounded-lg border border-border bg-muted/60 px-4 py-2.5 text-sm">{feedback}</div>}

      {!act?.canAccessDashboard && (
        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-5 rounded-2xl border border-border bg-card p-6">
          <div>
            <h1 className="text-xl font-extrabold text-foreground">Complete Workspace Activation</h1>
            <p className="mt-1 text-sm text-muted-foreground">
              Dashboard access unlocks only after <strong>both</strong> email verification and verified payment confirmation complete.
            </p>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <label className="text-xs font-medium">
              Choose Subscription Plan
              <select value={planId} onChange={(e) => setPlanId(e.target.value)} className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm">
                {(data?.plans ?? []).filter((p) => !p.is_custom_quote).map((p) => (
                  <option key={p.id} value={p.id}>{p.name}</option>
                ))}
              </select>
            </label>
            <label className="text-xs font-medium">
              Billing Cycle
              <select value={interval} onChange={(e) => setInterval(e.target.value as 'monthly' | 'annual')} className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm">
                <option value="monthly">Monthly</option>
                <option value="annual">Annual</option>
              </select>
            </label>
          </div>

          <div className="rounded-lg border border-border bg-background p-4 text-sm">
            <span className="text-muted-foreground">Payable ({selectedCurrency}): </span>
            <span className="font-mono font-bold text-foreground">
              {priceMinor !== null && priceMinor !== undefined ? formatMinor(priceMinor, selectedCurrency) : `Pending admin pricing in ${selectedCurrency}`}
            </span>
          </div>

          {(data?.paymentOptions ?? []).length === 0 ? (
            <p className="rounded-lg bg-muted/60 p-4 text-sm text-muted-foreground">
              No active BizVoxa platform payment methods are configured yet. Please contact <strong>Support@BizVoxa.Top</strong> to complete activation.
            </p>
          ) : (
            <>
              <label className="block text-xs font-medium">
                Select Payment Method
                <select value={optionId} onChange={(e) => setOptionId(e.target.value)} className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm">
                  {(data?.paymentOptions ?? []).map((o) => (
                    <option key={o.id} value={o.id}>{o.display_label} ({GATEWAY_REGISTRY[o.provider]?.name ?? o.provider})</option>
                  ))}
                </select>
              </label>

              {selectedOpt?.provider === 'upi_qr' && (
                <div className="grid gap-4 rounded-xl border border-[#006B5C]/30 bg-[#E6F4EE]/40 p-4 sm:grid-cols-2">
                  <div>
                    <p className="flex items-center gap-1.5 text-sm font-bold text-[#00382E]"><QrCode className="h-4 w-4" aria-hidden="true" />Scan &amp; Pay via UPI / VPA</p>
                    {upiVpa && <p className="mt-2 font-mono text-sm font-bold text-foreground">VPA: {upiVpa}</p>}
                    <p className="mt-1 text-xs text-muted-foreground">Payee: {payeeName}</p>
                    {upiVpa && (
                      <a
                        href={buildUpiDeepLink({ vpa: upiVpa, payeeName, amountMajor: priceMinor ? priceMinor / 100 : undefined, currency: selectedCurrency, note: `BizVoxa ${act?.tenantName ?? ''}` })}
                        className="mt-3 inline-flex rounded-lg bg-[#006B5C] px-3 py-1.5 text-xs font-semibold text-white"
                      >
                        Open UPI App
                      </a>
                    )}
                  </div>
                  {selectedOpt.qrSignedUrl && (
                    <div className="flex justify-center">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={selectedOpt.qrSignedUrl} alt="BizVoxa UPI payment QR code" className="h-44 w-44 rounded-lg border border-border bg-white object-contain p-2" />
                    </div>
                  )}
                </div>
              )}

              {isManual && (
                <div className="grid gap-3 sm:grid-cols-2">
                  <label className="text-xs font-medium sm:col-span-2">
                    UTR / Transaction Reference Number *
                    <input required minLength={3} value={utr} onChange={(e) => setUtr(e.target.value)} placeholder="e.g. 12-digit UTR or bank ref" className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 font-mono text-sm" />
                  </label>
                  <label className="text-xs font-medium sm:col-span-2">
                    Upload Payment Proof Screenshot (PNG/JPEG/WebP, max 5 MB)
                    <div className="mt-1 flex items-center gap-2">
                      <input type="file" accept="image/png,image/jpeg,image/webp" onChange={(e) => void handleProofUpload(e)} className="text-xs" />
                      {uploading && <Upload className="h-4 w-4 animate-pulse text-[#006B5C]" aria-hidden="true" />}
                      {proofPath && <span className="font-mono text-[11px] text-[#006B5C]">Attached ✓</span>}
                    </div>
                  </label>
                </div>
              )}

              <button
                type="submit"
                disabled={priceMinor === null || priceMinor === undefined}
                className="w-full rounded-lg bg-[#006B5C] px-5 py-2.5 text-sm font-semibold text-white hover:bg-[#00584B] disabled:opacity-50"
              >
                {isManual ? 'Submit Payment for Admin Verification' : 'Proceed to Verified Gateway Payment'}
              </button>
            </>
          )}
        </form>
      )}
    </div>
  );
}
