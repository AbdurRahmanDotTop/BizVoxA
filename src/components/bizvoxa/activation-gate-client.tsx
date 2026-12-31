'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  ExternalLink,
  FileDown,
  RefreshCw,
  ShieldCheck,
  Upload,
} from 'lucide-react';
import { BizVoxaLogo } from '@/components/bizvoxa/bizvoxa-logo';
import { CurrencySelector } from '@/components/bizvoxa/currency-selector';
import { useGlobalConfig } from '@/components/bizvoxa/global-config-provider';
import { PaymentMethodDetails } from '@/components/bizvoxa/payment-method-details';
import { launchGatewayCheckout } from '@/components/bizvoxa/gateway-checkout-launcher';
import { createClient } from '@/lib/supabase/client';
import { GATEWAY_REGISTRY } from '@/lib/payments/registry';
import {
  computePayableBreakdown,
  formatGatewayOptionLabel,
} from '@/lib/payments/payable-summary';
import type { PaymentProvider } from '@/lib/payments/adapter';

interface HistoryItem {
  id: string;
  submissionRef: string;
  planName: string;
  billing_interval: string | null;
  provider: string;
  provider_reference_id?: string | null;
  checkout_url?: string | null;
  checkout_mode?: string | null;
  gateway_payload_meta?: Record<string, unknown> | null;
  last_error_code?: string | null;
  last_error_message?: string | null;
  amount_minor: number;
  currency: string;
  status: string;
  offline_reference_note: string | null;
  rejection_reason: string | null;
  proofSignedUrl: string | null;
  created_at: string;
}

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
  checkedAt?: string;
  statusSummary?: 'active' | 'pending_email' | 'pending_manual_review' | 'pending_payment' | 'rejected' | 'suspended';
  statusMessage?: string;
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
  history: HistoryItem[];
}

function statusBadge(status: string): { label: string; cls: string } {
  if (status === 'paid' || status === 'offline_verified') return { label: 'Approved', cls: 'bg-[#E6F4EE] text-[#00473D]' };
  if (status === 'offline_awaiting_verification') return { label: 'Pending Verification', cls: 'bg-amber-500/15 text-amber-900 dark:text-amber-300' };
  if (status === 'failed' || status === 'rejected') return { label: 'Rejected', cls: 'bg-[#FFEDE9] text-[#5D1807]' };
  return { label: status, cls: 'bg-muted text-muted-foreground' };
}

type FeedbackState = { tone: 'ok' | 'pending' | 'err'; text: string } | null;

export function ActivationGateClient() {
  const { selectedCurrency, formatMinor } = useGlobalConfig();
  const [data, setData] = useState<ActivationData | null>(null);
  const [planId, setPlanId] = useState('');
  const [interval, setInterval] = useState<'monthly' | 'annual'>('monthly');
  const [optionId, setOptionId] = useState('');
  const [utr, setUtr] = useState('');
  const [proofPath, setProofPath] = useState('');
  const [uploading, setUploading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [checkingStatus, setCheckingStatus] = useState(false);
  const [lastCheckedAt, setLastCheckedAt] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<FeedbackState>(null);
  const [pendingCheckoutUrl, setPendingCheckoutUrl] = useState<string | null>(null);
  const inFlightCheckRef = useRef(false);

  const checkStatus = useCallback(
    async (explicit: boolean) => {
      if (inFlightCheckRef.current) return;
      inFlightCheckRef.current = true;
      if (explicit) setCheckingStatus(true);

      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 15_000);

      try {
        const res = await fetch(
          explicit ? '/api/onboarding/activation?check=true' : '/api/onboarding/activation',
          { cache: 'no-store', signal: controller.signal }
        );
        if (!res.ok) {
          const errBody = (await res.json().catch(() => ({}))) as { error?: string };
          if (explicit) {
            setFeedback({
              tone: 'err',
              text: errBody.error ?? `Status check failed (HTTP ${res.status}). Please retry.`,
            });
          }
          return;
        }
        const b = (await res.json().catch(() => null)) as ActivationData | null;
        if (!b || typeof b !== 'object') {
          if (explicit) {
            setFeedback({ tone: 'err', text: 'Received an unexpected response while checking status. Please retry.' });
          }
          return;
        }

        setData(b);
        setPlanId((prev) => prev || b.activation?.selectedPlanId || b.plans[0]?.id || '');
        setOptionId((prev) => prev || b.paymentOptions[0]?.id || '');
        const checkedTime = b.checkedAt ? new Date(b.checkedAt) : new Date();
        const timeStr = checkedTime.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
        setLastCheckedAt(timeStr);

        if (explicit) {
          const summary = b.statusSummary;
          if (summary === 'active' || b.activation?.canAccessDashboard) {
            setFeedback({
              tone: 'ok',
              text: `Verified at ${timeStr}: Your email and payment are confirmed — your workspace is active! Click Open Dashboard to continue.`,
            });
          } else if (summary === 'rejected' || summary === 'suspended') {
            setFeedback({
              tone: 'err',
              text: `${b.statusMessage ?? 'Payment verification failed.'} (Checked at ${timeStr})`,
            });
          } else {
            setFeedback({
              tone: 'pending',
              text: `${b.statusMessage ?? 'Still awaiting payment confirmation.'} (Checked at ${timeStr})`,
            });
          }
        }
      } catch (err) {
        if (explicit) {
          const isTimeout = err instanceof DOMException && err.name === 'AbortError';
          setFeedback({
            tone: 'err',
            text: isTimeout
              ? 'Status check timed out after 15 seconds. Please check your connection and try again.'
              : 'Network error while reaching the activation server. Please try again.',
          });
        }
      } finally {
        clearTimeout(timeoutId);
        inFlightCheckRef.current = false;
        if (explicit) setCheckingStatus(false);
      }
    },
    []
  );

  useEffect(() => {
    void checkStatus(false);
  }, [checkStatus]);

  async function handleResendEmail() {
    if (!data?.userEmail) return;
    setFeedback(null);
    const supabase = createClient();
    const { error } = await supabase.auth.resend({
      type: 'signup',
      email: data.userEmail,
      options: { emailRedirectTo: `${window.location.origin}/auth/callback?next=${encodeURIComponent('/onboarding/activate')}` },
    });
    setFeedback(
      error
        ? { tone: 'err', text: error.message }
        : { tone: 'ok', text: `Verification email resent to ${data.userEmail}.` }
    );
  }

  async function handleProofUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploading(true);
    setFeedback(null);
    try {
      const fd = new FormData();
      fd.append('purpose', 'activation_proof');
      fd.append('file', file);
      const res = await fetch('/api/payments/media', { method: 'POST', body: fd });
      const body = (await res.json().catch(() => ({}))) as { error?: string; path?: string };
      if (!res.ok || !body.path) {
        setFeedback({ tone: 'err', text: body.error ?? 'Proof upload failed.' });
        return;
      }
      setProofPath(body.path);
      setFeedback({ tone: 'ok', text: 'Payment proof screenshot uploaded securely (PNG/JPEG/WebP verified).' });
    } catch {
      setFeedback({ tone: 'err', text: 'Network error uploading proof screenshot.' });
    } finally {
      setUploading(false);
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (submitting) return;
    setFeedback(null);
    const opt = data?.paymentOptions.find((o) => o.id === optionId);
    if (!opt || !planId) {
      setFeedback({ tone: 'err', text: 'Select a plan and payment method.' });
      return;
    }
    setSubmitting(true);
    try {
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
      const body = (await res.json().catch(() => ({}))) as {
        error?: string;
        message?: string;
        mode?: string;
        checkoutMode?: 'redirect' | 'razorpay_modal' | 'payu_form';
        checkoutUrl?: string | null;
        gatewayPayloadMeta?: Record<string, unknown> | null;
        intent?: { id?: string };
      };
      if (!res.ok) {
        setFeedback({ tone: 'err', text: body.error ?? 'Could not initiate payment. Please check details or choose another method.' });
        return;
      }

      if (body.mode === 'gateway_checkout' && body.checkoutMode) {
        setFeedback({ tone: 'pending', text: body.message ?? 'Launching secure payment checkout...' });
        setPendingCheckoutUrl(body.checkoutUrl ?? null);
        await launchGatewayCheckout({
          checkoutMode: body.checkoutMode,
          checkoutUrl: body.checkoutUrl ?? null,
          gatewayPayloadMeta: body.gatewayPayloadMeta ?? null,
          onRazorpaySuccess: async (rzpPayload) => {
            setFeedback({ tone: 'pending', text: 'Payment completed in modal — verifying signature & status server-side...' });
            const vRes = await fetch('/api/onboarding/activation/verify', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ intentId: body.intent?.id, ...rzpPayload }),
            });
            const vBody = (await vRes.json().catch(() => ({}))) as { error?: string; message?: string; status?: string };
            setFeedback(
              vRes.ok && vBody.status === 'paid'
                ? { tone: 'ok', text: vBody.message ?? 'Payment verified!' }
                : { tone: vRes.ok ? 'pending' : 'err', text: vBody.message ?? vBody.error ?? 'Verification pending.' }
            );
            await checkStatus(false);
          },
          onCancelled: (msg) => {
            setFeedback({ tone: 'pending', text: msg });
            void checkStatus(false);
          },
          onError: (msg) => {
            setFeedback({ tone: 'err', text: msg });
            void checkStatus(false);
          },
        });
        return;
      }

      setFeedback({ tone: 'ok', text: body.message ?? 'Payment submitted successfully for verification.' });
      setUtr('');
      setProofPath('');
      await checkStatus(false);
    } catch {
      setFeedback({ tone: 'err', text: 'Network error while submitting payment details.' });
    } finally {
      setSubmitting(false);
    }
  }

  const act = data?.activation;
  const selectedOpt = data?.paymentOptions.find((o) => o.id === optionId);
  const selectedPlan = data?.plans.find((p) => p.id === planId);
  const explicitPrice = selectedPlan
    ? data?.planPrices.find((pp) => pp.plan_id === selectedPlan.id && pp.currency_code === selectedCurrency)
    : undefined;
  const baseMinor =
    interval === 'annual'
      ? (explicitPrice?.annual_price_minor ?? (selectedPlan?.currency === selectedCurrency ? selectedPlan?.annual_price_minor : null))
      : (explicitPrice?.monthly_price_minor ?? (selectedPlan?.currency === selectedCurrency ? selectedPlan?.monthly_price_minor : null));

  const payable = baseMinor !== null && baseMinor !== undefined
    ? computePayableBreakdown({ baseMinor, currency: selectedCurrency })
    : null;
  const formattedAmount = payable ? formatMinor(payable.totalMinor, selectedCurrency) : `Pending (${selectedCurrency})`;
  const isManual = selectedOpt ? GATEWAY_REGISTRY[selectedOpt.provider]?.isOffline : false;

  const feedbackStyle =
    feedback?.tone === 'ok'
      ? 'border-[#006B5C]/40 bg-[#E6F4EE] text-[#00382E]'
      : feedback?.tone === 'pending'
        ? 'border-amber-500/40 bg-amber-500/10 text-amber-950 dark:text-amber-200'
        : 'border-[#BA1A1A]/40 bg-[#FFEDE9] text-[#5D1807]';

  return (
    <div className="mx-auto max-w-4xl space-y-6 px-4 py-10 sm:px-6">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-border pb-4">
        <BizVoxaLogo variant="full" className="h-8 w-auto" />
        <div className="flex flex-wrap items-center gap-2">
          {lastCheckedAt && (
            <span className="text-[11px] text-muted-foreground" aria-live="polite">
              Last checked: {lastCheckedAt}
            </span>
          )}
          <CurrencySelector compact ariaLabel="Activation pricing currency" />
          <button
            type="button"
            disabled={checkingStatus}
            aria-busy={checkingStatus}
            onClick={() => void checkStatus(true)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-card px-3 py-1.5 text-xs font-semibold hover:bg-muted disabled:opacity-60"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${checkingStatus ? 'animate-spin text-[#006B5C]' : ''}`} aria-hidden="true" />
            {checkingStatus ? 'Checking...' : 'Check status'}
          </button>
        </div>
      </div>

      {/* Independent Status Tracker */}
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

      {feedback && (
        <div
          role={feedback.tone === 'err' ? 'alert' : 'status'}
          aria-live="polite"
          className={`flex items-start gap-2.5 rounded-xl border px-4 py-3 text-sm font-medium ${feedbackStyle}`}
        >
          {feedback.tone === 'ok' && <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-[#006B5C]" aria-hidden="true" />}
          {feedback.tone === 'pending' && <Clock className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" aria-hidden="true" />}
          {feedback.tone === 'err' && <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[#BA1A1A]" aria-hidden="true" />}
          <div className="space-y-2">
            <span>{feedback.text}</span>
            {pendingCheckoutUrl && (
              <div>
                <a
                  href={pendingCheckoutUrl}
                  className="inline-flex items-center gap-1 rounded-md bg-[#006B5C] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#00584B]"
                >
                  Open Checkout Page <ExternalLink className="h-3 w-3" aria-hidden="true" />
                </a>
              </div>
            )}
          </div>
        </div>
      )}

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

          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-background p-4 text-sm">
            <div>
              <span className="text-muted-foreground">Total Payable ({selectedCurrency}): </span>
              <span className="font-mono font-extrabold text-foreground">{formattedAmount}</span>
            </div>
            {selectedPlan && (
              <span className="text-xs text-muted-foreground">
                {selectedPlan.name} · {interval} (exact amount encoded in QR)
              </span>
            )}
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
                    <option key={o.id} value={o.id}>
                      {formatGatewayOptionLabel(o.display_label, GATEWAY_REGISTRY[o.provider]?.name ?? o.provider)}
                    </option>
                  ))}
                </select>
              </label>

              {selectedOpt && (
                <PaymentMethodDetails
                  provider={selectedOpt.provider}
                  publicConfig={selectedOpt.public_config ?? {}}
                  qrSignedUrl={selectedOpt.qrSignedUrl}
                  totalMinor={payable?.totalMinor ?? null}
                  currency={selectedCurrency}
                  formattedAmount={formattedAmount}
                  referenceNote={`${selectedPlan?.name ?? 'BizVoxa'} ${interval}`}
                />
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
                disabled={submitting || !payable}
                className="w-full rounded-lg bg-[#006B5C] px-5 py-2.5 text-sm font-semibold text-white hover:bg-[#00584B] disabled:opacity-50"
              >
                {submitting
                  ? 'Submitting...'
                  : isManual
                    ? 'Submit Payment for Admin Verification'
                    : 'Proceed to Verified Gateway Payment'}
              </button>
            </>
          )}
        </form>
      )}

      {/* Submitted Payment Verification History */}
      <section className="overflow-x-auto rounded-2xl border border-border bg-card" tabIndex={0} aria-label="Submitted activation payments">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-5 py-3">
          <h2 className="text-sm font-bold text-foreground">Submitted Payment Details &amp; Verification Status ({data?.history?.length ?? 0})</h2>
          <button
            type="button"
            disabled={checkingStatus}
            aria-busy={checkingStatus}
            onClick={() => void checkStatus(true)}
            className="inline-flex items-center gap-1 text-xs font-semibold text-[#006B5C] hover:underline disabled:opacity-60"
          >
            <RefreshCw className={`h-3 w-3 ${checkingStatus ? 'animate-spin' : ''}`} aria-hidden="true" />
            {checkingStatus ? 'Refreshing...' : 'Refresh status'}
          </button>
        </div>
        <table className="w-full min-w-[680px] text-left text-xs">
          <thead className="bg-muted/40 uppercase text-muted-foreground">
            <tr>
              <th className="px-4 py-2.5">Submission Ref / Date</th>
              <th className="px-4 py-2.5">Plan / Cycle</th>
              <th className="px-4 py-2.5">Method / UTR</th>
              <th className="px-4 py-2.5">Amount</th>
              <th className="px-4 py-2.5">Status</th>
              <th className="px-4 py-2.5">Proof / Remarks</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border/70">
            {(data?.history ?? []).length === 0 ? (
              <tr><td colSpan={6} className="px-4 py-5 text-center text-muted-foreground">No payment submissions yet.</td></tr>
            ) : (
              (data?.history ?? []).map((h) => {
                const badge = statusBadge(h.status);
                return (
                  <tr key={h.id}>
                    <td className="px-4 py-2.5">
                      <p className="font-mono font-semibold text-foreground">{h.submissionRef}</p>
                      <p className="text-[11px] text-muted-foreground">{new Date(h.created_at).toLocaleString('en-IN')}</p>
                    </td>
                    <td className="px-4 py-2.5">
                      <p className="font-semibold">{h.planName}</p>
                      <p className="text-[11px] text-muted-foreground">{h.billing_interval ?? 'monthly'}</p>
                    </td>
                    <td className="px-4 py-2.5">
                      <p className="font-mono">{GATEWAY_REGISTRY[h.provider as PaymentProvider]?.name ?? h.provider}</p>
                      {h.offline_reference_note && <p className="font-mono text-[11px] text-muted-foreground">UTR: {h.offline_reference_note}</p>}
                    </td>
                    <td className="px-4 py-2.5 font-mono font-semibold">{formatMinor(Number(h.amount_minor), h.currency)}</td>
                    <td className="px-4 py-2.5">
                      <span className={`inline-flex rounded-full px-2 py-0.5 text-[11px] font-semibold ${badge.cls}`}>{badge.label}</span>
                    </td>
                    <td className="px-4 py-2.5">
                      <div className="flex flex-wrap items-center gap-2">
                        {h.checkout_url && h.status === 'created' && (
                          <a href={h.checkout_url} className="inline-flex items-center gap-1 font-semibold text-[#006B5C] hover:underline">
                            Continue Checkout <ExternalLink className="h-3 w-3" aria-hidden="true" />
                          </a>
                        )}
                        {['paid', 'offline_verified'].includes(h.status) && (
                          <>
                            <a href={`/api/payments/receipt/${h.id}?format=pdf`} className="inline-flex items-center gap-1 font-semibold text-[#006B5C] hover:underline">
                              Download PDF <FileDown className="h-3 w-3" aria-hidden="true" />
                            </a>
                            <a href={`/api/payments/receipt/${h.id}?format=html`} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 font-medium text-muted-foreground hover:text-foreground hover:underline">
                              View <ExternalLink className="h-3 w-3" aria-hidden="true" />
                            </a>
                          </>
                        )}
                        {h.proofSignedUrl && (
                          <a href={h.proofSignedUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 font-semibold text-[#006B5C] hover:underline">
                            View Proof <ExternalLink className="h-3 w-3" aria-hidden="true" />
                          </a>
                        )}
                      </div>
                      {h.rejection_reason && (
                        <p className="mt-0.5 text-[11px] font-medium text-[#BA1A1A]">Reason: {h.rejection_reason}</p>
                      )}
                      {!h.checkout_url && !h.proofSignedUrl && !h.rejection_reason && !['paid', 'offline_verified'].includes(h.status) && <span className="text-muted-foreground">—</span>}
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </section>
    </div>
  );
}
