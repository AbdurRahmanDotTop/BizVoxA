'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import {
  ArrowUpRight,
  Check,
  CreditCard,
  DatabaseBackup,
  ExternalLink,
  FileDown,
  Lock,
  RefreshCw,
  ShieldCheck,
  Upload,
} from 'lucide-react';
import { CurrencySelector } from '@/components/bizvoxa/currency-selector';
import { useGlobalConfig } from '@/components/bizvoxa/global-config-provider';
import { useFeatureEntitlements } from '@/components/bizvoxa/feature-upgrade-gate';
import { PaymentMethodDetails } from '@/components/bizvoxa/payment-method-details';
import { launchGatewayCheckout } from '@/components/bizvoxa/gateway-checkout-launcher';
import { resolveNextHigherPlan } from '@/lib/billing/plan-hierarchy';
import { GATEWAY_REGISTRY } from '@/lib/payments/registry';
import {
  computePayableBreakdown,
  formatGatewayOptionLabel,
} from '@/lib/payments/payable-summary';
import type { PaymentProvider } from '@/lib/payments/adapter';

interface PlanRow {
  id: string;
  code: string;
  name: string;
  description: string;
  sort_order?: number | null;
  is_active?: boolean;
  is_custom_quote: boolean;
  currency: string;
  monthly_price_minor: number | null;
  annual_price_minor: number | null;
}

interface BillingPayload {
  entitlements: {
    currentPlan: { id: string; code: string; name: string } | null;
    subscriptionStatus: string | null;
    features: Record<string, { enabled: boolean; limitValue: number | null; source: string }>;
    eligiblePlansByFeature: Record<string, Array<{ id: string; code: string; name: string }>>;
  };
  currentPlanSortOrder?: number | null;
  plans: PlanRow[];
  planPrices: Array<{ plan_id: string; currency_code: string; monthly_price_minor: number | null; annual_price_minor: number | null }>;
  paymentOptions: Array<{
    id: string;
    provider: PaymentProvider;
    display_label: string;
    public_config: Record<string, unknown>;
    qrSignedUrl: string | null;
  }>;
  history: {
    intents: Array<{
      id: string;
      submissionRef?: string;
      planName?: string;
      billing_interval?: string | null;
      provider: string;
      checkout_url?: string | null;
      purpose: string;
      amount_minor: number;
      currency: string;
      status: string;
      offline_reference_note: string | null;
      rejection_reason: string | null;
      proofSignedUrl?: string | null;
      created_at: string;
    }>;
    invoices: Array<{
      id: string;
      invoice_number: string;
      total_minor: number;
      currency: string;
      status: string;
      issued_at: string;
    }>;
  };
}

function statusBadge(status: string): { label: string; cls: string } {
  if (status === 'paid' || status === 'offline_verified') return { label: 'Approved', cls: 'bg-[#E6F4EE] text-[#00473D]' };
  if (status === 'offline_awaiting_verification') return { label: 'Pending Verification', cls: 'bg-amber-500/15 text-amber-900 dark:text-amber-300' };
  if (status === 'failed' || status === 'rejected') return { label: 'Rejected', cls: 'bg-[#FFEDE9] text-[#5D1807]' };
  return { label: status, cls: 'bg-muted text-muted-foreground' };
}

export default function BillingSettingsPage() {
  const { selectedCurrency, formatMinor } = useGlobalConfig();
  const { refresh: refreshEntitlements } = useFeatureEntitlements();
  const [data, setData] = useState<BillingPayload | null>(null);
  const [targetPlanId, setTargetPlanId] = useState('');
  const [interval, setInterval] = useState<'monthly' | 'annual'>('monthly');
  const [optionId, setOptionId] = useState('');
  const [utr, setUtr] = useState('');
  const [proofPath, setProofPath] = useState('');
  const [uploading, setUploading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [lastCheckedAt, setLastCheckedAt] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ tone: 'ok' | 'err'; text: string } | null>(null);
  const lastResolvedPlanIdRef = useRef<string | null | undefined>(undefined);

  const load = useCallback(async (explicit = false) => {
    if (explicit) setRefreshing(true);
    try {
      const res = await fetch('/api/v1/billing/upgrade', { cache: 'no-store' });
      if (!res.ok) {
        if (explicit) setFeedback({ tone: 'err', text: `Failed to refresh billing status (HTTP ${res.status}).` });
        return;
      }
      const b = (await res.json()) as BillingPayload;
      setData(b);
      if (b.paymentOptions[0] && !optionId) setOptionId(b.paymentOptions[0].id);
      const nextCurrentId = b.entitlements.currentPlan?.id ?? null;
      const planChanged = lastResolvedPlanIdRef.current !== nextCurrentId;
      if (planChanged || !targetPlanId) {
        const hierarchy = resolveNextHigherPlan(b.plans, nextCurrentId, b.currentPlanSortOrder);
        setTargetPlanId(hierarchy.nextPlan?.id ?? '');
        lastResolvedPlanIdRef.current = nextCurrentId;
      }
      await refreshEntitlements();
      const timeStr = new Date().toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
      setLastCheckedAt(timeStr);
      if (explicit) {
        const pending = b.history.intents.filter((x) => x.status === 'offline_awaiting_verification').length;
        setFeedback({
          tone: 'ok',
          text: pending > 0
            ? `Status refreshed at ${timeStr}: Active plan "${b.entitlements.currentPlan?.name ?? 'None'}". ${pending} payment(s) pending Super Admin verification.`
            : `Status refreshed at ${timeStr}: Active plan "${b.entitlements.currentPlan?.name ?? 'None'}" (${b.entitlements.subscriptionStatus ?? 'inactive'}).`,
        });
      }
    } catch {
      if (explicit) setFeedback({ tone: 'err', text: 'Network error while refreshing billing status.' });
    } finally {
      if (explicit) setRefreshing(false);
    }
  }, [optionId, refreshEntitlements, targetPlanId]);

  useEffect(() => {
    let cancelled = false;
    async function init() {
      const res = await fetch('/api/v1/billing/upgrade', { cache: 'no-store' });
      if (!cancelled && res.ok) {
        const b = (await res.json()) as BillingPayload;
        setData(b);
        if (b.paymentOptions[0]) setOptionId(b.paymentOptions[0].id);
        const nextCurrentId = b.entitlements.currentPlan?.id ?? null;
        const hierarchy = resolveNextHigherPlan(b.plans, nextCurrentId, b.currentPlanSortOrder);
        setTargetPlanId(hierarchy.nextPlan?.id ?? '');
        lastResolvedPlanIdRef.current = nextCurrentId;
      }
    }
    void init();
    return () => { cancelled = true; };
  }, []);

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
    if (!res.ok || !body.path) {
      setFeedback({ tone: 'err', text: body.error ?? 'Proof upload failed.' });
      return;
    }
    setProofPath(body.path);
    setFeedback({ tone: 'ok', text: 'Payment proof screenshot uploaded securely.' });
  }

  async function handleUpgrade(e: React.FormEvent) {
    e.preventDefault();
    if (submitting) return;
    setFeedback(null);
    const opt = data?.paymentOptions.find((o) => o.id === optionId);
    if (!opt || !targetPlanId) {
      setFeedback({ tone: 'err', text: 'Choose a target plan and payment method.' });
      return;
    }
    setSubmitting(true);
    try {
      const res = await fetch('/api/v1/billing/upgrade', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          planId: targetPlanId,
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
        setFeedback({ tone: 'err', text: body.error ?? 'Could not submit upgrade request.' });
        return;
      }
      if (body.mode === 'gateway_checkout' && body.checkoutMode) {
        setFeedback({ tone: 'ok', text: body.message ?? 'Opening secure gateway checkout...' });
        await launchGatewayCheckout({
          checkoutMode: body.checkoutMode,
          checkoutUrl: body.checkoutUrl ?? null,
          gatewayPayloadMeta: body.gatewayPayloadMeta ?? null,
          onRazorpaySuccess: async (rzpPayload) => {
            const vRes = await fetch('/api/onboarding/activation/verify', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ intentId: body.intent?.id, ...rzpPayload }),
            });
            const vBody = (await vRes.json().catch(() => ({}))) as { error?: string; message?: string; status?: string };
            setFeedback(
              vRes.ok && vBody.status === 'paid'
                ? { tone: 'ok', text: vBody.message ?? 'Upgrade verified!' }
                : { tone: 'err', text: vBody.error ?? vBody.message ?? 'Verification pending.' }
            );
            await load();
          },
          onCancelled: (msg) => setFeedback({ tone: 'err', text: msg }),
          onError: (msg) => setFeedback({ tone: 'err', text: msg }),
        });
        return;
      }
      setFeedback({ tone: 'ok', text: body.message ?? 'Upgrade payment submitted for verification.' });
      setUtr('');
      setProofPath('');
      await load();
    } finally {
      setSubmitting(false);
    }
  }

  const currentPlan = data?.entitlements.currentPlan;
  const hierarchy = resolveNextHigherPlan(
    data?.plans ?? [],
    currentPlan?.id ?? null,
    data?.currentPlanSortOrder ?? null
  );
  const targetPlan = hierarchy.eligiblePlans.find((p) => p.id === targetPlanId);
  const selectedOpt = data?.paymentOptions.find((o) => o.id === optionId);
  const isManual = selectedOpt ? GATEWAY_REGISTRY[selectedOpt.provider]?.isOffline : false;
  const explicitPrice = targetPlan
    ? data?.planPrices.find((pp) => pp.plan_id === targetPlan.id && pp.currency_code === selectedCurrency)
    : undefined;
  const baseMinor =
    interval === 'annual'
      ? (explicitPrice?.annual_price_minor ?? (targetPlan?.currency === selectedCurrency ? targetPlan?.annual_price_minor : null))
      : (explicitPrice?.monthly_price_minor ?? (targetPlan?.currency === selectedCurrency ? targetPlan?.monthly_price_minor : null));

  const payable = baseMinor !== null && baseMinor !== undefined
    ? computePayableBreakdown({ baseMinor, currency: selectedCurrency })
    : null;
  const formattedAmount = payable ? formatMinor(payable.totalMinor, selectedCurrency) : `Pending (${selectedCurrency})`;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-extrabold tracking-tight text-foreground">
            <CreditCard className="h-6 w-6 text-[#006B5C]" aria-hidden="true" />
            Subscription, Billing &amp; Plan Upgrades
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Active plan entitlements are enforced across both UI and APIs. Upgrades take effect only after verified payment confirmation.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {lastCheckedAt && <span className="text-[11px] text-muted-foreground">Last checked: {lastCheckedAt}</span>}
          <CurrencySelector compact persistAccount ariaLabel="Billing currency" />
          <Link
            href="/settings?tab=backup"
            className="inline-flex items-center gap-1 rounded-lg border border-border px-3 py-1.5 text-xs font-semibold text-foreground hover:bg-muted"
          >
            <DatabaseBackup className="h-3.5 w-3.5 text-[#006B5C]" aria-hidden="true" />
            Backup &amp; Export
          </Link>
          <button
            type="button"
            disabled={refreshing}
            aria-busy={refreshing}
            onClick={() => void load(true)}
            className="inline-flex items-center gap-1 rounded-lg border border-border px-3 py-1.5 text-xs font-semibold hover:bg-muted disabled:opacity-60"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin text-[#006B5C]' : ''}`} aria-hidden="true" />
            {refreshing ? 'Refreshing...' : 'Refresh'}
          </button>
        </div>
      </div>

      <div className="grid gap-4 sm:grid-cols-3">
        <div className="rounded-xl border border-[#006B5C]/40 bg-[#E6F4EE]/50 p-5">
          <p className="text-xs font-semibold uppercase text-[#00473D]">Current Plan</p>
          <p className="mt-1 text-2xl font-extrabold text-[#101828]">{currentPlan?.name ?? 'None'}</p>
          <p className="mt-0.5 text-xs text-[#00473D]">Status: {data?.entitlements.subscriptionStatus ?? 'inactive'}</p>
        </div>
        <div className="rounded-xl border border-border bg-card p-5">
          <p className="text-xs font-semibold uppercase text-muted-foreground">Unlocked Modules</p>
          <p className="mt-1 text-2xl font-extrabold text-foreground">
            {Object.values(data?.entitlements.features ?? {}).filter((f) => f.enabled).length}
          </p>
          <p className="mt-0.5 text-xs text-muted-foreground">of {Object.keys(data?.entitlements.features ?? {}).length} platform capabilities</p>
        </div>
        <div className="rounded-xl border border-border bg-card p-5">
          <p className="text-xs font-semibold uppercase text-muted-foreground">Payment Submissions</p>
          <p className="mt-1 text-2xl font-extrabold text-foreground">{data?.history.intents.length ?? 0}</p>
          <p className="mt-0.5 text-xs text-muted-foreground">Scoped strictly to your workspace</p>
        </div>
      </div>

      {feedback && (
        <div
          role={feedback.tone === 'err' ? 'alert' : 'status'}
          className={`rounded-xl border px-4 py-3 text-sm font-medium ${
            feedback.tone === 'ok'
              ? 'border-[#006B5C]/40 bg-[#E6F4EE] text-[#00382E]'
              : 'border-[#BA1A1A]/40 bg-[#FFEDE9] text-[#5D1807]'
          }`}
        >
          {feedback.text}
        </div>
      )}

      {/* Feature Entitlement Matrix */}
      <section className="rounded-2xl border border-border bg-card p-5">
        <h2 className="text-sm font-bold text-foreground">Your Current Feature Entitlements</h2>
        <div className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {Object.entries(data?.entitlements.features ?? {}).map(([key, st]) => (
            <div
              key={key}
              className={`flex items-center justify-between rounded-lg border px-3 py-2 text-xs ${
                st.enabled ? 'border-[#006B5C]/30 bg-[#E6F4EE]/30 text-foreground' : 'border-border bg-muted/30 text-muted-foreground'
              }`}
            >
              <span className="truncate font-medium">{key.replace(/_/g, ' ')}</span>
              {st.enabled ? (
                <span className="ml-2 inline-flex shrink-0 items-center gap-1 font-bold text-[#006B5C]">
                  <Check className="h-3.5 w-3.5" aria-hidden="true" />
                  {st.limitValue !== null ? st.limitValue.toLocaleString('en-IN') : 'Active'}
                </span>
              ) : (
                <span className="ml-2 inline-flex shrink-0 items-center gap-1 text-amber-800 dark:text-amber-300">
                  <Lock className="h-3 w-3" aria-hidden="true" />Upgrade
                </span>
              )}
            </div>
          ))}
        </div>
      </section>

      {/* Upgrade Plan Form */}
      <form onSubmit={(e) => void handleUpgrade(e)} className="space-y-4 rounded-2xl border border-border bg-card p-6">
        <h2 className="flex items-center gap-2 text-base font-bold text-foreground">
          <ArrowUpRight className="h-4 w-4 text-[#006B5C]" aria-hidden="true" />
          Upgrade / Change Subscription Plan
        </h2>
        <div className="grid gap-4 sm:grid-cols-3">
          <label className="text-xs font-medium">
            Target Plan
            <select
              aria-label="Target Plan"
              value={targetPlanId}
              onChange={(e) => setTargetPlanId(e.target.value)}
              className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm"
            >
              {hierarchy.isOnHighestPlan && (
                <option value="">No higher plan available</option>
              )}
              {hierarchy.eligiblePlans.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                  {p.id === currentPlan?.id
                    ? ' (Current)'
                    : hierarchy.nextPlan?.id === p.id
                      ? ' (Recommended Upgrade)'
                      : ''}
                </option>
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
          <div className="flex flex-col justify-end rounded-lg border border-border bg-background px-3 py-2">
            <span className="text-[11px] text-muted-foreground">Payable ({selectedCurrency})</span>
            <span className="font-mono text-sm font-bold text-foreground">
              {targetPlanId ? formattedAmount : '—'}
            </span>
          </div>
        </div>
        {hierarchy.isOnHighestPlan && !targetPlanId && (
          <p className="rounded-lg border border-[#006B5C]/30 bg-[#E6F4EE]/60 px-3.5 py-2.5 text-xs font-medium text-[#00382E] dark:bg-[#009F88]/10 dark:text-[#A7F3D0]">
            You are currently on <strong>{currentPlan?.name}</strong>, our highest self-serve plan — no higher plan available. For custom Enterprise terms, contact <strong>Support@BizVoxa.Top</strong> or choose another plan above.
          </p>
        )}

        {(data?.paymentOptions ?? []).length === 0 ? (
          <p className="rounded-lg bg-muted p-4 text-xs text-muted-foreground">
            No platform payment methods configured yet. Contact <strong>Support@BizVoxa.Top</strong> to upgrade.
          </p>
        ) : (
          <>
            <label className="block text-xs font-medium">
              Payment Method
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
                referenceNote={`Upgrade ${targetPlan?.name ?? 'BizVoxa'} ${interval}`}
              />
            )}

            {isManual && (
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="text-xs font-medium">
                  UTR / Transaction Reference *
                  <input required minLength={3} value={utr} onChange={(e) => setUtr(e.target.value)} placeholder="12-digit UTR or bank ref" className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 font-mono text-sm" />
                </label>
                <label className="text-xs font-medium">
                  Proof Screenshot (PNG/JPEG/WebP, max 5 MB)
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
              disabled={submitting || !targetPlanId || !payable || targetPlanId === currentPlan?.id}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#006B5C] px-5 py-2.5 text-sm font-semibold text-white hover:bg-[#00584B] disabled:opacity-50"
            >
              <ShieldCheck className="h-4 w-4" aria-hidden="true" />
              {submitting
                ? 'Submitting...'
                : isManual
                  ? 'Submit Upgrade for Super Admin Verification'
                  : 'Proceed to Verified Upgrade Payment'}
            </button>
          </>
        )}
      </form>

      {/* Billing History */}
      <div className="overflow-x-auto rounded-2xl border border-border bg-card" tabIndex={0} aria-label="Workspace billing payment history">
        <div className="border-b border-border px-5 py-3">
          <h2 className="text-sm font-bold text-foreground">Payment &amp; Upgrade Verification History ({data?.history.intents.length ?? 0})</h2>
        </div>
        <table className="w-full min-w-[700px] text-left text-xs">
          <thead className="bg-muted/40 text-muted-foreground uppercase">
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
            {(data?.history.intents ?? []).length === 0 ? (
              <tr><td colSpan={6} className="px-4 py-5 text-center text-muted-foreground">No platform payment records yet.</td></tr>
            ) : (
              (data?.history.intents ?? []).map((i) => {
                const badge = statusBadge(i.status);
                return (
                  <tr key={i.id}>
                    <td className="px-4 py-2.5">
                      <p className="font-mono font-semibold text-foreground">{i.submissionRef ?? i.id.slice(0, 8)}</p>
                      <p className="text-[11px] text-muted-foreground">{new Date(i.created_at).toLocaleString('en-IN')}</p>
                    </td>
                    <td className="px-4 py-2.5">
                      <p className="font-semibold">{i.planName ?? 'Plan'}</p>
                      <p className="text-[11px] text-muted-foreground">{i.billing_interval ?? 'monthly'}</p>
                    </td>
                    <td className="px-4 py-2.5">
                      <p className="font-mono">{GATEWAY_REGISTRY[i.provider as PaymentProvider]?.name ?? i.provider}</p>
                      {i.offline_reference_note && <p className="font-mono text-[11px] text-muted-foreground">UTR: {i.offline_reference_note}</p>}
                    </td>
                    <td className="px-4 py-2.5 font-mono font-semibold">{formatMinor(Number(i.amount_minor), i.currency)}</td>
                    <td className="px-4 py-2.5">
                      <span className={`inline-flex rounded-full px-2 py-0.5 text-[11px] font-semibold ${badge.cls}`}>{badge.label}</span>
                    </td>
                    <td className="px-4 py-2.5">
                      <div className="flex flex-wrap items-center gap-2">
                        {i.checkout_url && i.status === 'created' && (
                          <a href={i.checkout_url} className="inline-flex items-center gap-1 font-semibold text-[#006B5C] hover:underline">
                            Continue Checkout <ExternalLink className="h-3 w-3" aria-hidden="true" />
                          </a>
                        )}
                        {['paid', 'offline_verified'].includes(i.status) && (
                          <>
                            <a href={`/api/payments/receipt/${i.id}?format=pdf`} className="inline-flex items-center gap-1 font-semibold text-[#006B5C] hover:underline">
                              Download PDF <FileDown className="h-3 w-3" aria-hidden="true" />
                            </a>
                            <a href={`/api/payments/receipt/${i.id}?format=html`} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 font-medium text-muted-foreground hover:text-foreground hover:underline">
                              View <ExternalLink className="h-3 w-3" aria-hidden="true" />
                            </a>
                          </>
                        )}
                        {i.proofSignedUrl && (
                          <a href={i.proofSignedUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 font-semibold text-[#006B5C] hover:underline">
                            View Proof <ExternalLink className="h-3 w-3" aria-hidden="true" />
                          </a>
                        )}
                      </div>
                      {i.rejection_reason && <p className="mt-0.5 text-[11px] font-medium text-[#BA1A1A]">Reason: {i.rejection_reason}</p>}
                      {!i.checkout_url && !i.proofSignedUrl && !i.rejection_reason && !['paid', 'offline_verified'].includes(i.status) && <span className="text-muted-foreground">—</span>}
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
