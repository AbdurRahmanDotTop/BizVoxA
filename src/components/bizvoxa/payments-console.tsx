'use client';

import { useCallback, useEffect, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import {
  CheckCircle2,
  Copy,
  CreditCard,
  FileText,
  Landmark,
  Layers,
  Plus,
  RefreshCw,
  ShieldCheck,
  Stethoscope,
  Trash2,
  Undo2,
  XCircle,
} from 'lucide-react';
import { StatusBadge } from '@/components/bizvoxa/status-badge';
import { useGlobalConfig } from '@/components/bizvoxa/global-config-provider';
import { CurrencySelector } from '@/components/bizvoxa/currency-selector';
import { PaymentMethodDetails } from '@/components/bizvoxa/payment-method-details';
import { launchGatewayCheckout } from '@/components/bizvoxa/gateway-checkout-launcher';
import { toMinorUnits } from '@/lib/currency/global';
import { computePayableBreakdown, formatGatewayOptionLabel } from '@/lib/payments/payable-summary';
import { ALL_PAYMENT_PROVIDERS, GATEWAY_REGISTRY } from '@/lib/payments/registry';
import type { PaymentProvider } from '@/lib/payments/adapter';

interface TenantGatewayRow {
  id: string;
  provider: PaymentProvider;
  environment: 'sandbox' | 'live';
  display_label: string;
  public_config: Record<string, unknown>;
  webhook_url_hint: string | null;
  is_active: boolean;
  health_status?: string;
  last_error?: string | null;
  last_tested_at?: string | null;
  created_at: string;
}

interface CustomerPlanRow {
  id: string;
  code: string;
  name: string;
  description: string;
  price_minor: number;
  currency: string;
  billing_interval: 'one_time' | 'monthly' | 'quarterly' | 'annual';
  is_active: boolean;
}

interface PaymentIntentRow {
  id: string;
  connection_id: string | null;
  purpose_type: string;
  amount_minor: number;
  amount_paid_minor: number;
  currency: string;
  status: string;
  created_at: string;
}

interface OfflineClaimRow {
  id: string;
  intent_id: string;
  method: string;
  claimed_amount_minor: number;
  currency: string;
  reference_note: string | null;
  status: string;
  created_at: string;
}

interface RefundRow {
  id: string;
  intent_id: string;
  amount_minor: number;
  currency: string;
  reason: string;
  status: string;
  created_at: string;
}

interface InvoiceRow {
  id: string;
  invoice_number: string;
  financial_year: string;
  customer_name: string;
  is_gst_invoice: boolean;
  total_minor: number;
  cgst_minor: number;
  sgst_minor: number;
  igst_minor: number;
  currency: string;
}

interface PlatformBillingSummary {
  subscription: {
    status: string;
    billing_interval: string;
    plans?: { name?: string; code?: string; currency?: string; monthly_price_minor?: number | null; is_custom_quote?: boolean } | null;
  } | null;
  platformInvoices: Array<{ id: string; invoice_number: string; total_minor: number; currency: string; status: string; issued_at: string }>;
}

type PayTab = 'overview' | 'gateways' | 'customer-plans' | 'offline-refunds' | 'invoices';

const VALID_PAY_TABS = new Set<string>(['overview', 'gateways', 'customer-plans', 'offline-refunds', 'invoices']);

export function PaymentsConsole() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { currencies, defaultCurrency, selectedCurrency, formatMinor } = useGlobalConfig();
  const rawTab = searchParams.get('tab') ?? 'overview';
  const tab: PayTab = VALID_PAY_TABS.has(rawTab) ? (rawTab as PayTab) : 'overview';
  const setTab = useCallback(
    (next: PayTab) => {
      const params = new URLSearchParams(searchParams.toString());
      params.set('tab', next);
      router.replace(`/payments?${params.toString()}`, { scroll: false });
    },
    [router, searchParams]
  );
  const [gateways, setGateways] = useState<TenantGatewayRow[]>([]);
  const [customerPlans, setCustomerPlans] = useState<CustomerPlanRow[]>([]);
  const [intents, setIntents] = useState<PaymentIntentRow[]>([]);
  const [offlineClaims, setOfflineClaims] = useState<OfflineClaimRow[]>([]);
  const [refunds, setRefunds] = useState<RefundRow[]>([]);
  const [invoices, setInvoices] = useState<InvoiceRow[]>([]);
  const [platformBilling, setPlatformBilling] = useState<PlatformBillingSummary | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [confirmDeleteGwId, setConfirmDeleteGwId] = useState<string | null>(null);

  // Payment link/intent form
  const [customerName, setCustomerName] = useState('');
  const [amountInr, setAmountInr] = useState('1000');
  const [currency, setCurrency] = useState(selectedCurrency || defaultCurrency);
  const [provider, setProvider] = useState<PaymentProvider>('razorpay');
  const [selectedConnId, setSelectedConnId] = useState('');
  const [offlineRef, setOfflineRef] = useState('');

  // Add tenant gateway form
  const [gwProvider, setGwProvider] = useState<PaymentProvider>('razorpay');
  const [gwEnv, setGwEnv] = useState<'sandbox' | 'live'>('sandbox');
  const [gwLabel, setGwLabel] = useState('');
  const [gwKeyId, setGwKeyId] = useState('');
  const [gwPgKid, setGwPgKid] = useState('');
  const [gwKeySecret, setGwKeySecret] = useState('');
  const [gwWebhookSecret, setGwWebhookSecret] = useState('');
  const [gwInstructions, setGwInstructions] = useState('');
  const [gwQrPath, setGwQrPath] = useState('');
  const [uploadingTenantQr, setUploadingTenantQr] = useState(false);
  const [gwBankHolder, setGwBankHolder] = useState('');
  const [gwBankName, setGwBankName] = useState('');
  const [gwBankAccount, setGwBankAccount] = useState('');
  const [gwBankIfsc, setGwBankIfsc] = useState('');
  const [gwBankBranch, setGwBankBranch] = useState('');
  const [gwBankUpi, setGwBankUpi] = useState('');

  // Customer plan form
  const [cpCode, setCpCode] = useState('');
  const [cpName, setCpName] = useState('');
  const [cpPrice, setCpPrice] = useState('999');
  const [cpCurrency, setCpCurrency] = useState(selectedCurrency || defaultCurrency);
  const [cpInterval, setCpInterval] = useState<'one_time' | 'monthly' | 'quarterly' | 'annual'>('one_time');

  // Offline verify notes + refund form
  const [claimNotes, setClaimNotes] = useState<Record<string, string>>({});
  const [refundIntentId, setRefundIntentId] = useState('');
  const [refundAmount, setRefundAmount] = useState('');
  const [refundReason, setRefundReason] = useState('');

  // Invoice form
  const [invCustomer, setInvCustomer] = useState('');
  const [invCurrency, setInvCurrency] = useState(selectedCurrency || defaultCurrency);
  const [invSubtotalInr, setInvSubtotalInr] = useState('1000');
  const [invTaxBps, setInvTaxBps] = useState('0');
  const [invSellerState, setInvSellerState] = useState('MH');
  const [invSupplyState, setInvSupplyState] = useState('MH');
  const [invIsGst, setInvIsGst] = useState(false);

  const loadAll = useCallback(async () => {
    try {
      const [gRes, cpRes, pRes, oRes, rRes, iRes, bRes] = await Promise.all([
        fetch('/api/v1/payments/connections', { cache: 'no-store' }),
        fetch('/api/v1/payments/customer-plans', { cache: 'no-store' }),
        fetch('/api/v1/payments/links', { cache: 'no-store' }),
        fetch('/api/v1/payments/offline-claims', { cache: 'no-store' }),
        fetch('/api/v1/payments/refunds', { cache: 'no-store' }),
        fetch('/api/v1/invoices', { cache: 'no-store' }),
        fetch('/api/v1/payments/billing-status', { cache: 'no-store' }),
      ]);
      if (gRes.ok) setGateways(((await gRes.json()) as { data?: TenantGatewayRow[] }).data ?? []);
      if (cpRes.ok) setCustomerPlans(((await cpRes.json()) as { data?: CustomerPlanRow[] }).data ?? []);
      if (pRes.ok) setIntents(((await pRes.json()) as { data?: PaymentIntentRow[] }).data ?? []);
      if (oRes.ok) setOfflineClaims(((await oRes.json()) as { data?: OfflineClaimRow[] }).data ?? []);
      if (rRes.ok) setRefunds(((await rRes.json()) as { data?: RefundRow[] }).data ?? []);
      if (iRes.ok) setInvoices(((await iRes.json()) as { data?: InvoiceRow[] }).data ?? []);
      if (bRes.ok) setPlatformBilling((await bRes.json()) as PlatformBillingSummary);
    } catch {
      setFeedback('Unable to reach workspace payment API endpoints.');
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    async function init() {
      try {
        const [gRes, cpRes, pRes, oRes, rRes, iRes, bRes] = await Promise.all([
          fetch('/api/v1/payments/connections', { cache: 'no-store' }),
          fetch('/api/v1/payments/customer-plans', { cache: 'no-store' }),
          fetch('/api/v1/payments/links', { cache: 'no-store' }),
          fetch('/api/v1/payments/offline-claims', { cache: 'no-store' }),
          fetch('/api/v1/payments/refunds', { cache: 'no-store' }),
          fetch('/api/v1/invoices', { cache: 'no-store' }),
          fetch('/api/v1/payments/billing-status', { cache: 'no-store' }),
        ]);
        if (cancelled) return;
        if (gRes.ok) setGateways(((await gRes.json()) as { data?: TenantGatewayRow[] }).data ?? []);
        if (cpRes.ok) setCustomerPlans(((await cpRes.json()) as { data?: CustomerPlanRow[] }).data ?? []);
        if (pRes.ok) setIntents(((await pRes.json()) as { data?: PaymentIntentRow[] }).data ?? []);
        if (oRes.ok) setOfflineClaims(((await oRes.json()) as { data?: OfflineClaimRow[] }).data ?? []);
        if (rRes.ok) setRefunds(((await rRes.json()) as { data?: RefundRow[] }).data ?? []);
        if (iRes.ok) setInvoices(((await iRes.json()) as { data?: InvoiceRow[] }).data ?? []);
        if (bRes.ok) setPlatformBilling((await bRes.json()) as PlatformBillingSummary);
      } catch {
        if (!cancelled) setFeedback('Unable to reach workspace payment API endpoints.');
      }
    }
    void init();
    return () => { cancelled = true; };
  }, []);

  const gwSpec = GATEWAY_REGISTRY[gwProvider];
  const matchingConns = gateways.filter((g) => g.provider === provider && g.is_active);

  async function handleCreateLink(e: React.FormEvent) {
    e.preventDefault();
    setFeedback(null);
    const res = await fetch('/api/v1/payments/links', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        purposeType: 'manual',
        connectionId: selectedConnId || undefined,
        amountMinor: Math.max(1, toMinorUnits(amountInr || '0', currency, currencies)),
        currency: currency.toUpperCase(),
        provider,
        customerName,
        offlineReferenceNote: offlineRef || undefined,
        idempotencyKey: `ui-pay-${crypto.randomUUID()}`,
      }),
    });
    const body = (await res.json().catch(() => ({}))) as {
      error?: string;
      data?: {
        sandboxNote?: string;
        checkoutMode?: 'redirect' | 'razorpay_modal' | 'payu_form' | 'manual' | null;
        checkoutUrl?: string | null;
        gatewayPayloadMeta?: Record<string, unknown> | null;
      };
    };
    if (!res.ok) { setFeedback(body.error ?? 'Could not create payment intent.'); return; }
    setCustomerName(''); setOfflineRef('');
    setFeedback(body.data?.sandboxNote ?? 'Payment intent created.');
    await loadAll();
    if (body.data?.checkoutMode && body.data.checkoutMode !== 'manual') {
      await launchGatewayCheckout({
        checkoutMode: body.data.checkoutMode,
        checkoutUrl: body.data.checkoutUrl ?? null,
        gatewayPayloadMeta: body.data.gatewayPayloadMeta ?? null,
        onCancelled: (m) => setFeedback(m),
        onError: (m) => setFeedback(m),
      });
    }
  }

  async function handleTenantQrUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploadingTenantQr(true);
    setFeedback(null);
    const fd = new FormData();
    fd.append('purpose', 'tenant_qr');
    fd.append('file', file);
    const res = await fetch('/api/payments/media', { method: 'POST', body: fd });
    const body = (await res.json().catch(() => ({}))) as { error?: string; path?: string };
    setUploadingTenantQr(false);
    if (!res.ok || !body.path) { setFeedback(body.error ?? 'QR upload failed.'); return; }
    setGwQrPath(body.path);
    setFeedback('Tenant UPI QR image uploaded securely.');
  }

  async function handleSaveGateway(e: React.FormEvent) {
    e.preventDefault();
    setFeedback(null);
    const publicConfig: Record<string, unknown> = {};
    if (gwProvider === 'upi_qr') {
      publicConfig.vpa = gwKeyId.trim();
      publicConfig.payeeName = gwKeySecret.trim();
      if (gwQrPath) publicConfig.qrStoragePath = gwQrPath;
      if (gwInstructions) publicConfig.instructions = gwInstructions;
    } else if (gwProvider === 'bank_transfer') {
      publicConfig.accountHolder = gwBankHolder.trim();
      publicConfig.bankName = gwBankName.trim();
      publicConfig.accountNumber = gwBankAccount.trim();
      publicConfig.ifscCode = gwBankIfsc.trim().toUpperCase();
      publicConfig.branchName = gwBankBranch.trim();
      if (gwBankUpi.trim()) publicConfig.upiId = gwBankUpi.trim();
      if (gwInstructions) publicConfig.instructions = gwInstructions;
    } else if (gwProvider === 'payglocal') {
      if (gwKeyId.trim()) publicConfig.merchantId = gwKeyId.trim();
      if (gwPgKid.trim()) publicConfig.keyId = gwPgKid.trim();
    } else if (gwSpec.isOffline && gwInstructions) {
      publicConfig.instructions = gwInstructions;
    }
    const res = await fetch('/api/v1/payments/connections', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        provider: gwProvider,
        environment: gwSpec.supportsSandbox ? gwEnv : 'live',
        displayLabel: gwLabel,
        keyId:
          gwProvider === 'bank_transfer'
            ? gwBankAccount.trim()
            : gwProvider === 'payglocal' && gwPgKid.trim()
              ? `${gwKeyId.trim()}::${gwPgKid.trim()}`
              : gwKeyId,
        keySecret: gwProvider === 'bank_transfer' ? gwBankIfsc.trim() : gwKeySecret,
        webhookSecret: gwWebhookSecret,
        publicConfig,
      }),
    });
    const body = (await res.json().catch(() => ({}))) as { error?: string; data?: { health_status?: string; last_error?: string | null } };
    if (!res.ok) { setFeedback(body.error ?? 'Could not save gateway.'); return; }
    setGwLabel(''); setGwKeyId(''); setGwPgKid(''); setGwKeySecret(''); setGwWebhookSecret(''); setGwInstructions(''); setGwQrPath('');
    setGwBankHolder(''); setGwBankName(''); setGwBankAccount(''); setGwBankIfsc(''); setGwBankBranch(''); setGwBankUpi('');
    setFeedback(
      body.data?.health_status === 'configuration_invalid'
        ? `Gateway saved, but Configuration Invalid: ${body.data.last_error ?? 'Check credentials.'}`
        : `Workspace gateway "${gwSpec.name}" encrypted & saved. Click "Test" to verify live connectivity.`
    );
    await loadAll();
  }

  async function testTenantGateway(g: TenantGatewayRow) {
    setFeedback(`Testing ${g.display_label}...`);
    const res = await fetch('/api/v1/payments/connections/test', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: g.id }),
    });
    const body = (await res.json().catch(() => ({}))) as { error?: string; result?: { healthStatus: string; summary: string; latencyMs: number } };
    if (!res.ok || !body.result) { setFeedback(body.error ?? 'Test failed.'); return; }
    setFeedback(`[${body.result.healthStatus.toUpperCase()} · ${body.result.latencyMs}ms] ${body.result.summary}`);
    await loadAll();
  }

  async function toggleGateway(g: TenantGatewayRow) {
    const res = await fetch('/api/v1/payments/connections', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: g.id, isActive: !g.is_active }),
    });
    if (res.ok) { setFeedback(`Updated ${g.display_label}.`); await loadAll(); }
  }

  async function deleteGateway(id: string) {
    const res = await fetch(`/api/v1/payments/connections?id=${encodeURIComponent(id)}`, { method: 'DELETE' });
    setConfirmDeleteGwId(null);
    if (res.ok) { setFeedback('Workspace gateway removed.'); await loadAll(); }
  }

  async function handleCreateCustomerPlan(e: React.FormEvent) {
    e.preventDefault();
    setFeedback(null);
    const res = await fetch('/api/v1/payments/customer-plans', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        code: cpCode,
        name: cpName,
        priceMinor: Math.max(0, toMinorUnits(cpPrice || '0', cpCurrency, currencies)),
        currency: cpCurrency.toUpperCase(),
        billingInterval: cpInterval,
      }),
    });
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    if (!res.ok) { setFeedback(body.error ?? 'Could not save customer plan.'); return; }
    setCpCode(''); setCpName('');
    setFeedback('Tenant customer plan saved (independent from BizVoxa platform pricing).');
    await loadAll();
  }

  async function verifyOfflineClaim(claim: OfflineClaimRow, decision: 'approve' | 'reject') {
    const note = (claimNotes[claim.id] ?? '').trim();
    if (note.length < 3) { setFeedback('Enter a bank/cash verification reference note (min 3 characters).'); return; }
    const res = await fetch(`/api/v1/payments/offline-claims/${claim.id}/verify`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        decision,
        receivedAmountMinor: claim.claimed_amount_minor,
        referenceNote: note,
      }),
    });
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    if (!res.ok) { setFeedback(body.error ?? 'Verification failed.'); return; }
    setFeedback(`Offline payment ${decision === 'approve' ? 'verified' : 'rejected'} with audit log.`);
    await loadAll();
  }

  async function handleCreateRefund(e: React.FormEvent) {
    e.preventDefault();
    setFeedback(null);
    const res = await fetch('/api/v1/payments/refunds', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        intentId: refundIntentId,
        amountMinor: Math.round(Number(refundAmount || '0') * 100),
        reason: refundReason,
      }),
    });
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    if (!res.ok) { setFeedback(body.error ?? 'Could not request refund.'); return; }
    setRefundIntentId(''); setRefundAmount(''); setRefundReason('');
    setFeedback('Refund request recorded.');
    await loadAll();
  }

  async function handleIssueInvoice(e: React.FormEvent) {
    e.preventDefault();
    setFeedback(null);
    const res = await fetch('/api/v1/invoices', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        customerName: invCustomer,
        subtotalMinor: Math.max(0, toMinorUnits(invSubtotalInr || '0', invCurrency, currencies)),
        taxRateBps: Number(invTaxBps || '0'),
        sellerStateCode: invSellerState,
        placeOfSupplyStateCode: invSupplyState,
        isGstInvoice: invIsGst,
        currency: invCurrency,
      }),
    });
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    if (!res.ok) { setFeedback(body.error ?? 'Could not issue invoice.'); return; }
    setInvCustomer('');
    setFeedback('Sequential invoice issued.');
    await loadAll();
  }

  const paidIntents = intents.filter((i) => ['paid', 'partially_paid', 'offline_verified'].includes(i.status));

  return (
    <div className="space-y-6 p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-2xl font-bold text-foreground">Workspace Payments &amp; Billing Center</h1>
            <StatusBadge status="beta" />
          </div>
          <p className="mt-1 text-sm text-muted-foreground">
            Your independent <strong>System B</strong> customer payment center — all 9 gateways settle directly to your own accounts.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadAll()}
          className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-card px-3 py-1.5 text-xs font-medium text-foreground hover:bg-muted"
        >
          <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
          Refresh
        </button>
      </div>

      {/* Clear separation banner: System A (read-only BizVoxa sub) vs System B (tenant customers) */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#006B5C]/25 bg-[#E6F4EE]/60 p-4 text-xs text-[#00382E] dark:bg-[#009F88]/10 dark:text-[#A7F3D0]">
        <div className="flex items-start gap-2">
          <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-[#006B5C]" aria-hidden="true" />
          <p>
            <strong>Separate from BizVoxa Platform Billing:</strong> Your tenant gateways below are strictly isolated from BizVoxa&apos;s own SaaS gateways and every other company.
            {platformBilling?.subscription?.plans?.name && (
              <> Active BizVoxa Plan: <strong>{platformBilling.subscription.plans.name}</strong> ({platformBilling.subscription.status}).</>
            )}
          </p>
        </div>
        <span className="font-mono text-[11px]">
          {platformBilling?.platformInvoices.length ?? 0} BizVoxa invoices (read-only)
        </span>
      </div>

      {/* Navigation Sub-tabs */}
      <nav aria-label="Payments sections" className="flex flex-wrap gap-1.5 border-b border-border pb-3">
        {[
          { key: 'overview' as PayTab, label: `Intents & Links (${intents.length})`, icon: CreditCard },
          { key: 'gateways' as PayTab, label: `My Gateways (${gateways.length}/9)`, icon: Landmark },
          { key: 'customer-plans' as PayTab, label: `My Customer Plans (${customerPlans.length})`, icon: Layers },
          { key: 'offline-refunds' as PayTab, label: `Offline & Refunds (${offlineClaims.length}/${refunds.length})`, icon: Undo2 },
          { key: 'invoices' as PayTab, label: `GST Invoices (${invoices.length})`, icon: FileText },
        ].map((t) => (
          <button
            key={t.key}
            type="button"
            onClick={() => setTab(t.key)}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
              tab === t.key ? 'bg-[#006B5C] text-white' : 'border border-border bg-card text-foreground hover:bg-muted'
            }`}
          >
            <t.icon className="h-3.5 w-3.5" aria-hidden="true" />
            {t.label}
          </button>
        ))}
      </nav>

      {feedback && (
        <div role="status" className="rounded-lg border border-border bg-muted/60 px-4 py-2.5 text-sm text-foreground">
          {feedback}
        </div>
      )}

      {tab === 'overview' && (
        <section className="rounded-xl border border-border bg-card p-5">
          <h2 className="text-base font-semibold text-foreground">Create Payment Intent / Link (All 9 Providers)</h2>
          <form onSubmit={(e) => void handleCreateLink(e)} className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <label className="text-xs font-medium text-foreground">
              Customer name
              <input required minLength={2} value={customerName} onChange={(e) => setCustomerName(e.target.value)} placeholder="e.g. Priya Sharma" className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm" />
            </label>
            <label className="text-xs font-medium text-foreground">
              Amount (major units)
              <input type="number" min={1} step="0.01" value={amountInr} onChange={(e) => setAmountInr(e.target.value)} className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm" />
            </label>
            <label className="text-xs font-medium text-foreground">
              Currency
              <div className="mt-1">
                <CurrencySelector value={currency} onChange={setCurrency} ariaLabel="Payment link currency" className="w-full rounded-md border border-border bg-background px-3 py-2 font-mono text-sm" />
              </div>
            </label>
            <label className="text-xs font-medium text-foreground">
              Payment Method / Gateway
              <select value={provider} onChange={(e) => { setProvider(e.target.value as PaymentProvider); setSelectedConnId(''); }} className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm">
                {ALL_PAYMENT_PROVIDERS.map((p) => (
                  <option key={p} value={p}>{GATEWAY_REGISTRY[p].name}</option>
                ))}
              </select>
            </label>
            <label className="text-xs font-medium text-foreground">
              Connected Account (optional)
              <select value={selectedConnId} onChange={(e) => setSelectedConnId(e.target.value)} className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm">
                <option value="">Default / sandbox</option>
                {matchingConns.map((c) => (
                  <option key={c.id} value={c.id}>
                    {formatGatewayOptionLabel(c.display_label, c.environment)}
                  </option>
                ))}
              </select>
            </label>
            {GATEWAY_REGISTRY[provider].isOffline ? (
              <label className="text-xs font-medium text-foreground">
                Customer UTR / Cash Note
                <input value={offlineRef} onChange={(e) => setOfflineRef(e.target.value)} placeholder="Queued for human verification" className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm" />
              </label>
            ) : (
              <div className="flex items-end">
                <button type="submit" className="w-full rounded-md bg-[#006B5C] px-4 py-2 text-sm font-semibold text-white hover:opacity-95">Create intent</button>
              </div>
            )}
            {GATEWAY_REGISTRY[provider].isOffline && (() => {
              const activeConn =
                matchingConns.find((c) => c.id === selectedConnId) ?? matchingConns[0];
              const linkPayable = computePayableBreakdown({
                baseMinor: Math.max(0, toMinorUnits(amountInr || '0', currency, currencies)),
                currency,
              });
              return (
                <>
                  <div className="sm:col-span-2 lg:col-span-3">
                    <PaymentMethodDetails
                      provider={provider}
                      publicConfig={activeConn?.public_config ?? {}}
                      totalMinor={linkPayable.totalMinor > 0 ? linkPayable.totalMinor : null}
                      currency={currency}
                      formattedAmount={formatMinor(linkPayable.totalMinor, currency)}
                      referenceNote={customerName || 'Payment'}
                    />
                  </div>
                  <div className="sm:col-span-2 lg:col-span-3 flex items-center justify-between gap-2">
                    <p className="text-xs text-muted-foreground">Offline methods always enter <code>offline_awaiting_verification</code> until verified by staff.</p>
                    <button type="submit" className="rounded-md bg-[#006B5C] px-4 py-2 text-sm font-semibold text-white">Queue Offline Payment</button>
                  </div>
                </>
              );
            })()}
          </form>

          <ul className="mt-5 divide-y divide-border text-sm">
            {intents.length === 0 ? (
              <li className="py-3 text-muted-foreground">No payment intents recorded yet.</li>
            ) : (
              intents.map((p) => (
                <li key={p.id} className="flex items-center justify-between py-2.5">
                  <div>
                    <p className="font-mono text-xs font-semibold text-foreground">{p.status}</p>
                    <p className="text-xs text-muted-foreground">{p.purpose_type} · {p.id.slice(0, 8)}</p>
                  </div>
                  <span className="font-mono text-xs text-foreground">{formatMinor(p.amount_minor, p.currency)}</span>
                </li>
              ))
            )}
          </ul>
        </section>
      )}

      {tab === 'gateways' && (
        <div className="space-y-6">
          <form onSubmit={(e) => void handleSaveGateway(e)} className="grid gap-3 rounded-xl border border-border bg-card p-5 md:grid-cols-2 lg:grid-cols-3">
            <h2 className="md:col-span-2 lg:col-span-3 flex items-center gap-1.5 text-sm font-bold">
              <Plus className="h-4 w-4 text-[#006B5C]" aria-hidden="true" />
              Connect Your Own Merchant Gateway (All 9 Supported Options)
            </h2>
            <label className="text-xs font-medium">
              Gateway Provider
              <select value={gwProvider} onChange={(e) => setGwProvider(e.target.value as PaymentProvider)} className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-xs">
                {ALL_PAYMENT_PROVIDERS.map((p) => <option key={p} value={p}>{GATEWAY_REGISTRY[p].name}</option>)}
              </select>
            </label>
            <label className="text-xs font-medium">
              Display Label
              <input required value={gwLabel} onChange={(e) => setGwLabel(e.target.value)} placeholder={`My ${gwSpec.name}`} className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-xs" />
            </label>
            {gwSpec.supportsSandbox ? (
              <label className="text-xs font-medium">
                Mode
                <select value={gwEnv} onChange={(e) => setGwEnv(e.target.value as 'sandbox' | 'live')} className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-xs">
                  <option value="sandbox">Sandbox / Test Mode</option>
                  <option value="live">Live Mode</option>
                </select>
              </label>
            ) : (
              <div className="flex items-end text-xs text-muted-foreground">Offline manual verification only</div>
            )}
            <p className="md:col-span-2 lg:col-span-3 rounded-lg bg-muted/50 px-3 py-2 text-[11px] text-muted-foreground">
              <strong>Eligibility:</strong> {gwSpec.eligibilityNote}
            </p>
            {gwProvider === 'bank_transfer' ? (
              <>
                <label className="text-xs font-medium">Account Holder Name *
                  <input required value={gwBankHolder} onChange={(e) => setGwBankHolder(e.target.value)} className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-xs" />
                </label>
                <label className="text-xs font-medium">Bank Name *
                  <input required value={gwBankName} onChange={(e) => setGwBankName(e.target.value)} className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-xs" />
                </label>
                <label className="text-xs font-medium">Account Number *
                  <input required value={gwBankAccount} onChange={(e) => setGwBankAccount(e.target.value)} className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 font-mono text-xs" />
                </label>
                <label className="text-xs font-medium">IFSC / SWIFT Code *
                  <input required value={gwBankIfsc} onChange={(e) => setGwBankIfsc(e.target.value.toUpperCase())} className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 font-mono text-xs" />
                </label>
                <label className="text-xs font-medium">Branch Name *
                  <input required value={gwBankBranch} onChange={(e) => setGwBankBranch(e.target.value)} className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-xs" />
                </label>
                <label className="text-xs font-medium">Optional UPI ID
                  <input value={gwBankUpi} onChange={(e) => setGwBankUpi(e.target.value)} className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 font-mono text-xs" />
                </label>
              </>
            ) : gwProvider === 'payglocal' ? (
              <>
                <label className="text-xs font-medium">Merchant ID (MID) *
                  <input value={gwKeyId} onChange={(e) => setGwKeyId(e.target.value)} autoComplete="off" className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 font-mono text-xs" />
                </label>
                <label className="text-xs font-medium">Key ID (KID) *
                  <input value={gwPgKid} onChange={(e) => setGwPgKid(e.target.value)} autoComplete="off" className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 font-mono text-xs" />
                </label>
                <label className="text-xs font-medium">Webhook HMAC Secret (x-gl-digest)
                  <input type="password" value={gwWebhookSecret} onChange={(e) => setGwWebhookSecret(e.target.value)} autoComplete="new-password" className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 font-mono text-xs" />
                </label>
                <label className="md:col-span-2 lg:col-span-3 text-xs font-medium">Merchant RS256 Private Key (PEM — multi-line) *
                  <textarea rows={4} value={gwKeySecret} onChange={(e) => setGwKeySecret(e.target.value)} placeholder={'-----BEGIN PRIVATE KEY-----\n...\n-----END PRIVATE KEY-----'} className="mt-1 w-full rounded-md border border-border bg-background p-2.5 font-mono text-[11px]" />
                </label>
              </>
            ) : (
              <>
                <label className="text-xs font-medium">{gwSpec.credentialLabels.keyIdLabel}
                  <input value={gwKeyId} onChange={(e) => setGwKeyId(e.target.value)} autoComplete="off" className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 font-mono text-xs" />
                </label>
                <label className="text-xs font-medium">{gwSpec.credentialLabels.keySecretLabel}
                  <input type="password" value={gwKeySecret} onChange={(e) => setGwKeySecret(e.target.value)} autoComplete="new-password" className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 font-mono text-xs" />
                </label>
                <label className="text-xs font-medium">{gwSpec.credentialLabels.webhookSecretLabel}
                  <input type="password" value={gwWebhookSecret} onChange={(e) => setGwWebhookSecret(e.target.value)} autoComplete="new-password" className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 font-mono text-xs" />
                </label>
              </>
            )}
            {gwProvider === 'upi_qr' && (
              <label className="md:col-span-2 lg:col-span-3 text-xs font-medium">
                Upload Your UPI QR Code Image (PNG/JPEG/WebP, max 5 MB)
                <div className="mt-1 flex items-center gap-3">
                  <input type="file" accept="image/png,image/jpeg,image/webp" onChange={(e) => void handleTenantQrUpload(e)} className="text-xs" />
                  {uploadingTenantQr && <span className="text-xs text-muted-foreground">Uploading...</span>}
                  {gwQrPath && <span className="font-mono text-xs text-[#006B5C]">QR uploaded ✓</span>}
                </div>
              </label>
            )}
            {gwSpec.isOffline && (
              <label className="md:col-span-2 lg:col-span-3 text-xs font-medium">Customer Instructions
                <input value={gwInstructions} onChange={(e) => setGwInstructions(e.target.value)} placeholder="Displayed to customers (never put secrets here)" className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-xs" />
              </label>
            )}
            <div className="md:col-span-2 lg:col-span-3 flex justify-end">
              <button type="submit" className="rounded-md bg-[#006B5C] px-4 py-2 text-xs font-semibold text-white">Save Encrypted Gateway</button>
            </div>
          </form>

          <div className="overflow-x-auto rounded-xl border border-border bg-card" tabIndex={0} aria-label="Workspace connected payment gateways">
            <table className="w-full min-w-[680px] text-left text-xs">
              <thead className="border-b border-border bg-muted/40 uppercase text-muted-foreground">
                <tr><th className="px-4 py-2.5">Gateway</th><th className="px-4 py-2.5">Mode</th><th className="px-4 py-2.5">Webhook URL</th><th className="px-4 py-2.5">Status</th><th className="px-4 py-2.5">Actions</th></tr>
              </thead>
              <tbody className="divide-y divide-border/60">
                {gateways.length === 0 ? (
                  <tr><td colSpan={5} className="px-4 py-4 text-muted-foreground">No workspace gateways connected yet.</td></tr>
                ) : gateways.map((g) => (
                  <tr key={g.id}>
                    <td className="px-4 py-2.5">
                      <p className="font-semibold">{g.display_label}</p>
                      <p className="font-mono text-[11px] text-muted-foreground">{GATEWAY_REGISTRY[g.provider]?.name ?? g.provider}</p>
                      {typeof g.public_config?.accountMasked === 'string' && <p className="font-mono text-[11px] text-muted-foreground">Acct: {g.public_config.accountMasked}</p>}
                    </td>
                    <td className="px-4 py-2.5 font-mono uppercase">{g.environment}</td>
                    <td className="px-4 py-2.5">
                      {g.webhook_url_hint ? (
                        <button type="button" onClick={() => { void navigator.clipboard?.writeText(`${window.location.origin}${g.webhook_url_hint}`); setFeedback(`Copied webhook URL for ${g.display_label}`); }} className="inline-flex items-center gap-1 rounded border border-border px-2 py-1 hover:bg-muted">
                          <Copy className="h-3 w-3" aria-hidden="true" />Copy URL
                        </button>
                      ) : <span className="text-muted-foreground">Manual verify</span>}
                    </td>
                    <td className="px-4 py-2.5 font-mono">
                      <span>{g.is_active ? 'active' : 'disabled'}</span>
                      {g.health_status && <span className="ml-1 rounded bg-muted px-1.5 py-0.5 text-[10px]">{g.health_status}</span>}
                      {g.last_error && <p className="mt-0.5 max-w-[200px] text-[10px] text-[#BA1A1A]">{g.last_error}</p>}
                    </td>
                    <td className="px-4 py-2.5 flex items-center gap-1.5">
                      <button type="button" onClick={() => void testTenantGateway(g)} className="inline-flex items-center gap-1 rounded border border-[#006B5C]/40 bg-[#E6F4EE]/60 px-2 py-1 text-[11px] font-semibold text-[#00473D]">
                        <Stethoscope className="h-3 w-3" aria-hidden="true" />Test
                      </button>
                      <button type="button" onClick={() => void toggleGateway(g)} className="rounded border border-border px-2 py-1 hover:bg-muted">{g.is_active ? 'Disable' : 'Enable'}</button>
                      {confirmDeleteGwId === g.id ? (
                        <>
                          <button type="button" onClick={() => void deleteGateway(g.id)} className="rounded bg-[#BA1A1A] px-2 py-1 text-white">Confirm</button>
                          <button type="button" onClick={() => setConfirmDeleteGwId(null)} className="rounded border border-border px-2 py-1">Cancel</button>
                        </>
                      ) : (
                        <button type="button" aria-label={`Delete ${g.display_label}`} onClick={() => setConfirmDeleteGwId(g.id)} className="rounded border border-border p-1 text-[#BA1A1A]"><Trash2 className="h-3.5 w-3.5" aria-hidden="true" /></button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {tab === 'customer-plans' && (
        <div className="grid gap-6 lg:grid-cols-2">
          <form onSubmit={(e) => void handleCreateCustomerPlan(e)} className="grid gap-3 rounded-xl border border-border bg-card p-5 sm:grid-cols-2">
            <h2 className="sm:col-span-2 text-sm font-bold">Create Customer Plan / Package</h2>
            <p className="sm:col-span-2 text-xs text-muted-foreground">Independent plans you sell to your own customers — separate from BizVoxa platform pricing.</p>
            <input required value={cpCode} onChange={(e) => setCpCode(e.target.value.toLowerCase())} placeholder="code (e.g. vip-pass)" className="rounded-md border border-border bg-background px-3 py-2 font-mono text-xs" />
            <input required value={cpName} onChange={(e) => setCpName(e.target.value)} placeholder="Plan Name" className="rounded-md border border-border bg-background px-3 py-2 text-xs" />
            <input required type="number" min={0} step="0.01" value={cpPrice} onChange={(e) => setCpPrice(e.target.value)} placeholder="Price" className="rounded-md border border-border bg-background px-3 py-2 text-xs" />
            <CurrencySelector value={cpCurrency} onChange={setCpCurrency} ariaLabel="Customer plan currency" className="rounded-md border border-border bg-background px-3 py-2 font-mono text-xs" />
            <select aria-label="Customer plan billing interval" value={cpInterval} onChange={(e) => setCpInterval(e.target.value as typeof cpInterval)} className="rounded-md border border-border bg-background px-3 py-2 text-xs">
              <option value="one_time">One-time</option>
              <option value="monthly">Monthly</option>
              <option value="quarterly">Quarterly</option>
              <option value="annual">Annual</option>
            </select>
            <button type="submit" className="rounded-md bg-[#006B5C] px-4 py-2 text-xs font-semibold text-white">Save Plan</button>
          </form>

          <div className="rounded-xl border border-border bg-card p-5">
            <h2 className="text-sm font-bold">Your Customer Plans ({customerPlans.length})</h2>
            <ul className="mt-3 divide-y divide-border text-xs">
              {customerPlans.length === 0 ? (
                <li className="py-3 text-muted-foreground">No customer plans created yet.</li>
              ) : customerPlans.map((cp) => (
                <li key={cp.id} className="flex items-center justify-between py-2.5">
                  <div>
                    <p className="font-semibold">{cp.name}</p>
                    <p className="font-mono text-[11px] text-muted-foreground">{cp.code} · {cp.billing_interval}</p>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="font-mono">{formatMinor(cp.price_minor, cp.currency)}</span>
                    <button type="button" aria-label={`Delete ${cp.name}`} onClick={() => void fetch(`/api/v1/payments/customer-plans?id=${encodeURIComponent(cp.id)}`, { method: 'DELETE' }).then(() => loadAll())} className="rounded border border-border p-1 text-[#BA1A1A]"><Trash2 className="h-3 w-3" aria-hidden="true" /></button>
                  </div>
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}

      {tab === 'offline-refunds' && (
        <div className="grid gap-6 lg:grid-cols-2">
          <div className="rounded-xl border border-border bg-card p-5">
            <h2 className="text-sm font-bold">Offline Claims — Human Verification Only ({offlineClaims.length})</h2>
            <p className="mt-1 text-xs text-muted-foreground">Bank transfers &amp; cash never auto-approve from customer screenshots.</p>
            <ul className="mt-3 divide-y divide-border text-xs">
              {offlineClaims.length === 0 ? (
                <li className="py-3 text-muted-foreground">No offline payment claims awaiting review.</li>
              ) : offlineClaims.map((c) => (
                <li key={c.id} className="space-y-2 py-3">
                  <div className="flex items-center justify-between">
                    <span className="font-mono font-semibold">{c.method} · {c.currency} {(c.claimed_amount_minor / 100).toFixed(2)}</span>
                    <span className="rounded bg-muted px-2 py-0.5 font-mono text-[11px]">{c.status}</span>
                  </div>
                  {c.reference_note && <p className="text-muted-foreground">{c.reference_note}</p>}
                  {c.status === 'offline_awaiting_verification' && (
                    <div className="flex flex-wrap gap-1.5">
                      <input value={claimNotes[c.id] ?? ''} onChange={(e) => setClaimNotes((p) => ({ ...p, [c.id]: e.target.value }))} placeholder="Verified UTR / receipt #" className="flex-1 rounded border border-border bg-background px-2 py-1 text-xs" />
                      <button type="button" onClick={() => void verifyOfflineClaim(c, 'approve')} className="inline-flex items-center gap-1 rounded bg-[#006B5C] px-2.5 py-1 font-semibold text-white"><CheckCircle2 className="h-3 w-3" aria-hidden="true" />Approve</button>
                      <button type="button" onClick={() => void verifyOfflineClaim(c, 'reject')} className="inline-flex items-center gap-1 rounded border border-border px-2.5 py-1 text-[#BA1A1A]"><XCircle className="h-3 w-3" aria-hidden="true" />Reject</button>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          </div>

          <div className="space-y-4 rounded-xl border border-border bg-card p-5">
            <h2 className="text-sm font-bold">Request Refund ({refunds.length})</h2>
            <form onSubmit={(e) => void handleCreateRefund(e)} className="grid gap-2.5">
              <select aria-label="Verified paid intent to refund" required value={refundIntentId} onChange={(e) => setRefundIntentId(e.target.value)} className="rounded-md border border-border bg-background px-3 py-2 text-xs">
                <option value="">Select verified paid intent...</option>
                {paidIntents.map((i) => <option key={i.id} value={i.id}>{i.id.slice(0, 8)} · {i.currency} {((i.amount_paid_minor || i.amount_minor) / 100).toFixed(2)}</option>)}
              </select>
              <input required type="number" min={1} step="0.01" value={refundAmount} onChange={(e) => setRefundAmount(e.target.value)} placeholder="Refund amount" className="rounded-md border border-border bg-background px-3 py-2 text-xs" />
              <input required minLength={3} value={refundReason} onChange={(e) => setRefundReason(e.target.value)} placeholder="Reason for refund" className="rounded-md border border-border bg-background px-3 py-2 text-xs" />
              <button type="submit" className="rounded-md bg-[#101828] px-4 py-2 text-xs font-semibold text-white">Submit Refund Request</button>
            </form>
            <ul className="divide-y divide-border text-xs">
              {refunds.map((r) => (
                <li key={r.id} className="flex items-center justify-between py-2">
                  <div><p className="font-mono font-semibold">{r.currency} {(r.amount_minor / 100).toFixed(2)}</p><p className="text-muted-foreground">{r.reason}</p></div>
                  <span className="rounded bg-muted px-2 py-0.5 font-mono text-[11px]">{r.status}</span>
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}

      {tab === 'invoices' && (
        <section className="rounded-xl border border-border bg-card p-5">
          <h2 className="flex items-center gap-2 text-base font-semibold text-foreground"><FileText className="h-4 w-4 text-[#006B5C]" aria-hidden="true" />GST-Ready Invoices ({invoices.length})</h2>
          <form onSubmit={(e) => void handleIssueInvoice(e)} className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <label className="text-xs font-medium text-foreground sm:col-span-2 lg:col-span-3">
              Customer / legal name
              <input required minLength={2} value={invCustomer} onChange={(e) => setInvCustomer(e.target.value)} placeholder="Customer or business name" className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm" />
            </label>
            <label className="text-xs font-medium text-foreground">Subtotal ({invCurrency})
              <input type="number" min={0} step="0.01" value={invSubtotalInr} onChange={(e) => setInvSubtotalInr(e.target.value)} className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm" />
            </label>
            <label className="text-xs font-medium text-foreground">Currency
              <div className="mt-1">
                <CurrencySelector value={invCurrency} onChange={setInvCurrency} ariaLabel="Invoice currency" className="w-full rounded-md border border-border bg-background px-3 py-2 font-mono text-sm" />
              </div>
            </label>
            <label className="text-xs font-medium text-foreground">Tax rate (bps, e.g. 1800 = 18%)
              <input type="number" min={0} max={5000} value={invTaxBps} onChange={(e) => setInvTaxBps(e.target.value)} className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm" />
            </label>
            <label className="text-xs font-medium text-foreground">Seller state code
              <input value={invSellerState} onChange={(e) => setInvSellerState(e.target.value.toUpperCase())} className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm" />
            </label>
            <label className="text-xs font-medium text-foreground">Place of supply state
              <input value={invSupplyState} onChange={(e) => setInvSupplyState(e.target.value.toUpperCase())} className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm" />
            </label>
            <label className="flex items-center gap-2 text-xs font-medium text-foreground">
              <input type="checkbox" checked={invIsGst} onChange={(e) => setInvIsGst(e.target.checked)} />
              Mark as GST tax invoice (CA-verified rate)
            </label>
            <button type="submit" className="rounded-md bg-[#006B5C] px-4 py-2 text-sm font-semibold text-white">Issue invoice</button>
          </form>
          <ul className="mt-4 divide-y divide-border text-sm">
            {invoices.length === 0 ? (
              <li className="py-3 text-muted-foreground">No invoices issued yet.</li>
            ) : invoices.map((inv) => (
              <li key={inv.id} className="flex items-center justify-between py-2.5">
                <div><p className="font-mono text-xs font-semibold">{inv.invoice_number}</p><p className="text-xs text-muted-foreground">{inv.customer_name}</p></div>
                <span className="font-mono text-xs">{formatMinor(inv.total_minor, inv.currency)}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
