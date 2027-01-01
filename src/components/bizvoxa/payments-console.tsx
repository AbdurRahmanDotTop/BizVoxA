'use client';

import { useCallback, useEffect, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import {
  CheckCircle2,
  Copy,
  CreditCard,
  ExternalLink,
  FileDown,
  FileText,
  Landmark,
  Layers,
  Loader2,
  Pencil,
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
import {
  AdminFeedbackBanner,
  AdminModal,
  readApiJson,
  useAdminAction,
} from '@/components/bizvoxa/super-admin/admin-ui';
import {
  EMPTY_PAYGLOCAL_FORM,
  PayGlocalConfigFields,
  PayGlocalSetupGuide,
  buildPayGlocalPublicConfig,
  hydratePayGlocalForm,
  type PayGlocalFormState,
} from '@/components/bizvoxa/payglocal-config-section';
import { getCurrencySymbol, toMinorUnits } from '@/lib/currency/global';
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
  diagnostics_json?: {
    code?: string;
    summary?: string;
    details?: string[];
    issues?: string[];
    warnings?: string[];
    webhookConfigured?: boolean;
    latencyMs?: number;
  };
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
  provider?: PaymentProvider | null;
  connection_label?: string | null;
  environment?: 'sandbox' | 'live' | null;
  purpose_type: string;
  amount_minor: number;
  amount_paid_minor: number;
  currency: string;
  status: string;
  checkout_url?: string | null;
  checkout_mode?: string | null;
  provider_reference_id?: string | null;
  last_error_code?: string | null;
  last_error_message?: string | null;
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
  provider_refund_id?: string | null;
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

function HealthBadge({ status }: { status?: string }) {
  const s = status ?? 'configured';
  const map: Record<string, { label: string; cls: string }> = {
    operational: { label: 'Operational', cls: 'bg-[#E6F4EE] text-[#00473D]' },
    connected: { label: 'Connected (no webhook)', cls: 'bg-[#EEF3FF] text-[#1D4ED8]' },
    configured: { label: 'Configured (untested)', cls: 'bg-muted text-foreground' },
    configuration_invalid: { label: 'Configuration Invalid', cls: 'bg-[#FFEDE9] text-[#5D1807]' },
    disconnected: { label: 'Disconnected', cls: 'bg-amber-500/15 text-amber-900 dark:text-amber-300' },
    error: { label: 'Connection Error', cls: 'bg-[#FFEDE9] text-[#5D1807]' },
  };
  const info = map[s] ?? { label: s, cls: 'bg-muted text-muted-foreground' };
  return (
    <span className={`inline-flex rounded-full px-2 py-0.5 text-[10px] font-semibold whitespace-nowrap ${info.cls}`}>
      {info.label}
    </span>
  );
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
  const [deleteTargetGw, setDeleteTargetGw] = useState<TenantGatewayRow | null>(null);
  const [editingGw, setEditingGw] = useState<TenantGatewayRow | null>(null);

  const { busyKey, isBusy, feedback, setFeedback, clearFeedback, runAction } = useAdminAction();

  // Payment link/intent form
  const [purposeType, setPurposeType] = useState<'manual' | 'booking' | 'order' | 'invoice'>(() => {
    const raw = searchParams.get('purposeType');
    return raw === 'booking' || raw === 'order' || raw === 'invoice' ? raw : 'manual';
  });
  const [purposeId, setPurposeId] = useState<string>(() => searchParams.get('purposeId') ?? '');
  const [customerName, setCustomerName] = useState(() => searchParams.get('name') ?? '');
  const [customerEmail, setCustomerEmail] = useState(() => searchParams.get('email') ?? '');
  const [customerPhone, setCustomerPhone] = useState(() => searchParams.get('phone') ?? '');
  const [amountInr, setAmountInr] = useState(() => searchParams.get('amount') ?? '1000');
  const [currency, setCurrency] = useState(() => searchParams.get('currency') || selectedCurrency || defaultCurrency);
  const [provider, setProvider] = useState<PaymentProvider>('razorpay');
  const [selectedConnId, setSelectedConnId] = useState('');
  const [offlineRef, setOfflineRef] = useState('');

  // Add / Edit tenant gateway form (reused for both Create & Edit!)
  const [gwProvider, setGwProvider] = useState<PaymentProvider>('razorpay');
  const [gwEnv, setGwEnv] = useState<'sandbox' | 'live'>('sandbox');
  const [gwLabel, setGwLabel] = useState('');
  const [gwKeyId, setGwKeyId] = useState('');
  const [gwPgForm, setGwPgForm] = useState<PayGlocalFormState>(EMPTY_PAYGLOCAL_FORM);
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

  const resetGatewayForm = useCallback(() => {
    setEditingGw(null);
    setGwLabel('');
    setGwKeyId('');
    setGwPgForm(EMPTY_PAYGLOCAL_FORM);
    setGwKeySecret('');
    setGwWebhookSecret('');
    setGwInstructions('');
    setGwQrPath('');
    setGwBankHolder('');
    setGwBankName('');
    setGwBankAccount('');
    setGwBankIfsc('');
    setGwBankBranch('');
    setGwBankUpi('');
  }, []);

  const hydrateGatewayForEdit = useCallback((g: TenantGatewayRow) => {
    const cfg = g.public_config ?? {};
    setEditingGw(g);
    setGwProvider(g.provider);
    setGwEnv(g.environment);
    setGwLabel(g.display_label);
    setGwKeyId(g.provider === 'upi_qr' ? String(cfg.vpa ?? '') : '');
    setGwKeySecret(g.provider === 'upi_qr' ? String(cfg.payeeName ?? '') : '');
    setGwWebhookSecret('');
    setGwInstructions(String(cfg.instructions ?? ''));
    setGwQrPath(String(cfg.qrStoragePath ?? ''));
    if (g.provider === 'bank_transfer') {
      setGwBankHolder(String(cfg.accountHolder ?? ''));
      setGwBankName(String(cfg.bankName ?? ''));
      setGwBankAccount(String(cfg.accountNumber ?? ''));
      setGwBankIfsc(String(cfg.ifscCode ?? ''));
      setGwBankBranch(String(cfg.branchName ?? ''));
      setGwBankUpi(String(cfg.upiId ?? ''));
    } else if (g.provider === 'payglocal') {
      setGwPgForm(hydratePayGlocalForm(cfg));
    } else {
      setGwPgForm(EMPTY_PAYGLOCAL_FORM);
    }
  }, []);

  const loadAll = useCallback(async () => {
    const [gRes, cpRes, pRes, oRes, rRes, iRes, bRes] = await Promise.all([
      fetch('/api/v1/payments/connections', { cache: 'no-store' }),
      fetch('/api/v1/payments/customer-plans', { cache: 'no-store' }),
      fetch('/api/v1/payments/links', { cache: 'no-store' }),
      fetch('/api/v1/payments/offline-claims', { cache: 'no-store' }),
      fetch('/api/v1/payments/refunds', { cache: 'no-store' }),
      fetch('/api/v1/invoices', { cache: 'no-store' }),
      fetch('/api/v1/payments/billing-status', { cache: 'no-store' }),
    ]);
    const errors: string[] = [];
    if (gRes.ok) {
      setGateways(((await gRes.json()) as { data?: TenantGatewayRow[] }).data ?? []);
    } else if (gRes.status !== 403) {
      errors.push(`Gateways (${gRes.status})`);
    }
    if (cpRes.ok) setCustomerPlans(((await cpRes.json()) as { data?: CustomerPlanRow[] }).data ?? []);
    else if (cpRes.status !== 403) errors.push(`Customer Plans (${cpRes.status})`);
    if (pRes.ok) setIntents(((await pRes.json()) as { data?: PaymentIntentRow[] }).data ?? []);
    else if (pRes.status !== 403) errors.push(`Payment Intents (${pRes.status})`);
    if (oRes.ok) setOfflineClaims(((await oRes.json()) as { data?: OfflineClaimRow[] }).data ?? []);
    else if (oRes.status !== 403) errors.push(`Offline Claims (${oRes.status})`);
    if (rRes.ok) setRefunds(((await rRes.json()) as { data?: RefundRow[] }).data ?? []);
    else if (rRes.status !== 403) errors.push(`Refunds (${rRes.status})`);
    if (iRes.ok) setInvoices(((await iRes.json()) as { data?: InvoiceRow[] }).data ?? []);
    else if (iRes.status !== 403) errors.push(`Invoices (${iRes.status})`);
    if (bRes.ok) setPlatformBilling((await bRes.json()) as PlatformBillingSummary);
    if (errors.length > 0) {
      setFeedback({
        tone: 'err',
        text: `Failed to load workspace payment data: ${errors.join(', ')}. Please click Refresh or contact support.`,
      });
    }
  }, [setFeedback]);

  useEffect(() => {
    let cancelled = false;
    async function init() {
      try {
        await loadAll();
      } catch {
        if (!cancelled) setFeedback({ tone: 'err', text: 'Unable to reach workspace payment API endpoints.' });
      }
    }
    void init();
    return () => { cancelled = true; };
  }, [loadAll, setFeedback]);

  const matchingConns = gateways.filter((g) => g.provider === provider && g.is_active);
  const paidIntents = intents.filter((i) => ['paid', 'partially_paid', 'partially_refunded', 'offline_verified'].includes(i.status));
  const selectedRefundIntent = paidIntents.find((i) => i.id === refundIntentId) ?? null;

  async function handleCreateLink(e: React.FormEvent) {
    e.preventDefault();
    const out = await runAction(
      'pay:link',
      `Creating ${GATEWAY_REGISTRY[provider].name} payment intent...`,
      async () => {
        const res = await fetch('/api/v1/payments/links', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            purposeType,
            purposeId: purposeId || undefined,
            connectionId: selectedConnId || undefined,
            amountMinor: Math.max(1, toMinorUnits(amountInr || '0', currency, currencies)),
            currency: currency.toUpperCase(),
            provider,
            customerName,
            customerEmail: customerEmail.trim() || undefined,
            customerPhone: customerPhone.trim() || undefined,
            offlineReferenceNote: offlineRef || undefined,
            idempotencyKey: `ui-pay-${crypto.randomUUID()}`,
          }),
        });
        const body = await readApiJson<{
          error?: string;
          data?: {
            sandboxNote?: string;
            checkoutMode?: 'redirect' | 'razorpay_modal' | 'payu_form' | 'manual' | null;
            checkoutUrl?: string | null;
            gatewayPayloadMeta?: Record<string, unknown> | null;
          };
        }>(res, 'Could not create payment intent');
        await loadAll();
        return body.data;
      }
    );
    if (out) {
      setCustomerName('');
      setCustomerEmail('');
      setCustomerPhone('');
      setOfflineRef('');
      setPurposeType('manual');
      setPurposeId('');
      setFeedback({ tone: 'ok', text: out.sandboxNote ?? 'Payment intent created.' });
      if (out.checkoutMode && out.checkoutMode !== 'manual') {
        await launchGatewayCheckout({
          checkoutMode: out.checkoutMode,
          checkoutUrl: out.checkoutUrl ?? null,
          gatewayPayloadMeta: out.gatewayPayloadMeta ?? null,
          onCancelled: (m) => setFeedback({ tone: 'warn', text: m }),
          onError: (m) => setFeedback({ tone: 'err', text: m }),
        });
      }
    }
  }

  async function verifyIntentStatus(intent: PaymentIntentRow) {
    const out = await runAction(
      `pay:verify:${intent.id}`,
      `Checking live status for ${intent.id.slice(0, 8)}...`,
      async () => {
        const res = await fetch(`/api/v1/payments/links/${encodeURIComponent(intent.id)}/verify`, {
          method: 'POST',
        });
        const body = await readApiJson<{
          error?: string;
          result?: { settled: boolean; outcome: string; message: string };
        }>(res, 'Status check failed');
        await loadAll();
        return body.result;
      }
    );
    if (out) {
      setFeedback({
        tone: out.settled ? 'ok' : out.outcome === 'failed' || out.outcome === 'disputed' || out.outcome === 'verify_error' ? 'err' : 'warn',
        text: out.message,
      });
    }
  }

  async function handleTenantQrUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploadingTenantQr(true);
    try {
      const fd = new FormData();
      fd.append('purpose', 'tenant_qr');
      fd.append('file', file);
      const res = await fetch('/api/payments/media', { method: 'POST', body: fd });
      const body = await readApiJson<{ error?: string; path?: string }>(res, 'QR upload failed');
      if (body.path) {
        setGwQrPath(body.path);
        setFeedback({ tone: 'ok', text: 'UPI QR image uploaded securely.' });
      }
    } catch (err) {
      setFeedback({ tone: 'err', text: err instanceof Error ? err.message : 'QR upload failed.' });
    } finally {
      setUploadingTenantQr(false);
    }
  }

  function buildGatewayPublicConfig(prov: PaymentProvider): Record<string, unknown> {
    const cfg: Record<string, unknown> = {};
    if (prov === 'upi_qr') {
      cfg.vpa = gwKeyId.trim();
      cfg.payeeName = gwKeySecret.trim();
      if (gwQrPath) cfg.qrStoragePath = gwQrPath;
      if (gwInstructions) cfg.instructions = gwInstructions;
    } else if (prov === 'bank_transfer') {
      cfg.accountHolder = gwBankHolder.trim();
      cfg.bankName = gwBankName.trim();
      cfg.accountNumber = gwBankAccount.trim();
      cfg.ifscCode = gwBankIfsc.trim().toUpperCase();
      cfg.branchName = gwBankBranch.trim();
      if (gwBankUpi.trim()) cfg.upiId = gwBankUpi.trim();
      if (gwInstructions) cfg.instructions = gwInstructions;
    } else if (prov === 'payglocal') {
      return buildPayGlocalPublicConfig(gwPgForm);
    } else if (GATEWAY_REGISTRY[prov].isOffline && gwInstructions) {
      cfg.instructions = gwInstructions;
    }
    return cfg;
  }

  async function handleSaveGateway(e: React.FormEvent) {
    e.preventDefault();
    const isEdit = Boolean(editingGw);
    const prov = isEdit ? editingGw!.provider : gwProvider;
    const spec = GATEWAY_REGISTRY[prov];
    const publicConfig = buildGatewayPublicConfig(prov);

    const payloadKeyId =
      prov === 'bank_transfer'
        ? gwBankAccount.trim()
        : prov === 'payglocal'
          ? (gwPgForm.merchantId.trim() && gwPgForm.keyId.trim()
              ? `${gwPgForm.merchantId.trim()}::${gwPgForm.keyId.trim()}`
              : '')
          : gwKeyId.trim();
    const payloadSecret =
      prov === 'bank_transfer'
        ? gwBankIfsc.trim()
        : prov === 'payglocal'
          ? gwPgForm.privateKeyPem
          : gwKeySecret;
    const payloadWh = prov === 'payglocal' ? gwPgForm.webhookSecret : gwWebhookSecret;

    const out = await runAction(
      'gw:save',
      isEdit ? `Updating ${gwLabel}...` : `Encrypting & saving ${spec.name}...`,
      async () => {
        const bodyObj = isEdit
          ? {
              id: editingGw!.id,
              displayLabel: gwLabel.trim(),
              environment: spec.supportsSandbox ? gwEnv : 'live',
              ...(payloadKeyId ? { keyId: payloadKeyId } : {}),
              ...(payloadSecret ? { keySecret: payloadSecret } : {}),
              ...(payloadWh ? { webhookSecret: payloadWh } : {}),
              publicConfig,
            }
          : {
              provider: prov,
              environment: spec.supportsSandbox ? gwEnv : 'live',
              displayLabel: gwLabel.trim(),
              keyId: payloadKeyId,
              keySecret: payloadSecret,
              webhookSecret: payloadWh,
              publicConfig,
            };

        const res = await fetch('/api/v1/payments/connections', {
          method: isEdit ? 'PATCH' : 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(bodyObj),
        });
        const body = await readApiJson<{
          error?: string;
          data?: { health_status?: string; last_error?: string | null };
        }>(res, 'Could not save gateway');
        await loadAll();
        return body.data;
      }
    );
    if (out) {
      resetGatewayForm();
      setFeedback({
        tone: out.health_status === 'configuration_invalid' ? 'warn' : 'ok',
        text:
          out.health_status === 'configuration_invalid'
            ? `Saved, but Configuration Invalid: ${out.last_error ?? 'Check credentials.'} Update keys and click Test Connection.`
            : `${isEdit ? 'Updated' : 'Connected'} "${spec.name}" securely.${out.health_status === 'configured' ? ' Click "Test" to verify live API connectivity.' : ''}`,
      });
    }
  }

  async function testTenantGateway(g: TenantGatewayRow) {
    const out = await runAction(
      `gw:test:${g.id}`,
      `Testing live API connectivity for ${g.display_label}...`,
      async () => {
        const res = await fetch('/api/v1/payments/connections/test', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ id: g.id }),
        });
        const body = await readApiJson<{
          error?: string;
          result?: { ok: boolean; healthStatus: string; summary: string; details?: string[]; latencyMs: number };
        }>(res, 'Gateway health check failed');
        await loadAll();
        return body.result;
      }
    );
    if (out) {
      setFeedback({
        tone: out.ok ? 'ok' : 'err',
        text: `[${out.healthStatus.toUpperCase()} · ${out.latencyMs}ms] ${out.summary}${out.details?.length ? ` — ${out.details.join(' ')}` : ''}`,
      });
    }
  }

  async function toggleGateway(g: TenantGatewayRow) {
    await runAction(
      `gw:toggle:${g.id}`,
      `${g.is_active ? 'Disabling' : 'Enabling'} ${g.display_label}...`,
      async () => {
        const res = await fetch('/api/v1/payments/connections', {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ id: g.id, isActive: !g.is_active }),
        });
        await readApiJson(res, 'Could not toggle gateway');
        await loadAll();
      },
      `${g.display_label} ${g.is_active ? 'disabled' : 'enabled'}.`
    );
  }

  async function confirmDeleteGateway() {
    if (!deleteTargetGw) return;
    const t = deleteTargetGw;
    const ok = await runAction(
      `gw:del:${t.id}`,
      `Deleting ${t.display_label}...`,
      async () => {
        const res = await fetch(`/api/v1/payments/connections?id=${encodeURIComponent(t.id)}`, { method: 'DELETE' });
        await readApiJson(res, 'Could not delete gateway');
        await loadAll();
        return true;
      },
      `Removed ${t.display_label}.`
    );
    if (ok) setDeleteTargetGw(null);
  }

  async function handleCreateCustomerPlan(e: React.FormEvent) {
    e.preventDefault();
    const ok = await runAction(
      'cp:save',
      'Saving customer plan...',
      async () => {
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
        await readApiJson(res, 'Could not save customer plan');
        await loadAll();
        return true;
      },
      'Tenant customer plan saved.'
    );
    if (ok) { setCpCode(''); setCpName(''); }
  }

  async function verifyOfflineClaim(claim: OfflineClaimRow, decision: 'approve' | 'reject') {
    const note = (claimNotes[claim.id] ?? '').trim();
    if (note.length < 3) {
      setFeedback({ tone: 'err', text: 'Enter a bank/cash verification reference note (min 3 characters).' });
      return;
    }
    await runAction(
      `off:${claim.id}:${decision}`,
      `${decision === 'approve' ? 'Approving' : 'Rejecting'} offline payment...`,
      async () => {
        const res = await fetch(`/api/v1/payments/offline-claims/${claim.id}/verify`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            decision,
            receivedAmountMinor: claim.claimed_amount_minor,
            referenceNote: note,
          }),
        });
        await readApiJson(res, 'Verification failed');
        await loadAll();
      },
      `Offline payment ${decision === 'approve' ? 'verified' : 'rejected'} with audit log.`
    );
  }

  async function handleCreateRefund(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedRefundIntent) {
      setFeedback({ tone: 'err', text: 'Select a verified paid intent first.' });
      return;
    }
    const amtMinor = toMinorUnits(refundAmount || '0', selectedRefundIntent.currency, currencies);
    if (amtMinor <= 0) {
      setFeedback({ tone: 'err', text: 'Refund amount must be greater than zero.' });
      return;
    }
    const out = await runAction(
      'refund:create',
      'Submitting refund...',
      async () => {
        const res = await fetch('/api/v1/payments/refunds', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ intentId: refundIntentId, amountMinor: amtMinor, reason: refundReason }),
        });
        const body = await readApiJson<{ error?: string; note?: string }>(res, 'Could not process refund');
        await loadAll();
        return body.note ?? 'Refund submitted.';
      }
    );
    if (out) {
      setRefundIntentId('');
      setRefundAmount('');
      setRefundReason('');
      setFeedback({ tone: 'ok', text: out });
    }
  }

  async function handleIssueInvoice(e: React.FormEvent) {
    e.preventDefault();
    const ok = await runAction(
      'inv:issue',
      'Issuing invoice...',
      async () => {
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
        await readApiJson(res, 'Could not issue invoice');
        await loadAll();
        return true;
      },
      'Sequential invoice issued.'
    );
    if (ok) setInvCustomer('');
  }

  function renderGatewayFormFields(isEditMode: boolean) {
    const activeProv = isEditMode && editingGw ? editingGw.provider : gwProvider;
    const spec = GATEWAY_REGISTRY[activeProv];
    return (
      <>
        {!isEditMode && (
          <label className="text-xs font-medium">
            Gateway Provider
            <select value={gwProvider} onChange={(e) => setGwProvider(e.target.value as PaymentProvider)} className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-xs">
              {ALL_PAYMENT_PROVIDERS.map((p) => <option key={p} value={p}>{GATEWAY_REGISTRY[p].name}</option>)}
            </select>
          </label>
        )}
        <label className="text-xs font-medium">
          Display Label *
          <input required value={gwLabel} onChange={(e) => setGwLabel(e.target.value)} placeholder={`My ${spec.name}`} className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-xs" />
        </label>
        {spec.supportsSandbox ? (
          <label className="text-xs font-medium">
            Environment / Mode
            <select value={gwEnv} onChange={(e) => setGwEnv(e.target.value as 'sandbox' | 'live')} className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-xs">
              <option value="sandbox">Sandbox / Test Mode</option>
              <option value="live">Live Mode</option>
            </select>
          </label>
        ) : (
          <div className="flex items-end pb-2 text-xs text-muted-foreground">Offline manual verification only</div>
        )}
        <p className="md:col-span-2 lg:col-span-3 rounded-lg bg-muted/50 px-3 py-2 text-[11px] text-muted-foreground">
          <strong>Eligibility:</strong> {spec.eligibilityNote}
          {!spec.isOffline && <> · <strong>Webhook:</strong> {spec.webhookScheme}</>}
        </p>

        {activeProv === 'bank_transfer' ? (
          <>
            <label className="text-xs font-medium">Account Holder Name *<input required value={gwBankHolder} onChange={(e) => setGwBankHolder(e.target.value)} className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-xs" /></label>
            <label className="text-xs font-medium">Bank Name *<input required value={gwBankName} onChange={(e) => setGwBankName(e.target.value)} className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-xs" /></label>
            <label className="text-xs font-medium">Account Number *<input required value={gwBankAccount} onChange={(e) => setGwBankAccount(e.target.value)} className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 font-mono text-xs" /></label>
            <label className="text-xs font-medium">IFSC / SWIFT Code *<input required value={gwBankIfsc} onChange={(e) => setGwBankIfsc(e.target.value.toUpperCase())} className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 font-mono text-xs" /></label>
            <label className="text-xs font-medium">Branch Name *<input required value={gwBankBranch} onChange={(e) => setGwBankBranch(e.target.value)} className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-xs" /></label>
            <label className="text-xs font-medium">Optional UPI ID<input value={gwBankUpi} onChange={(e) => setGwBankUpi(e.target.value)} className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 font-mono text-xs" /></label>
          </>
        ) : activeProv === 'payglocal' ? (
          <PayGlocalConfigFields value={gwPgForm} onChange={setGwPgForm} environment={gwEnv} isEditing={isEditMode} />
        ) : (
          <>
            <label className="text-xs font-medium">
              {spec.credentialLabels.keyIdLabel}
              <input value={gwKeyId} onChange={(e) => setGwKeyId(e.target.value)} placeholder={isEditMode && !spec.isOffline ? 'Leave blank to keep stored value' : ''} autoComplete="off" className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 font-mono text-xs" />
            </label>
            <label className="text-xs font-medium">
              {spec.credentialLabels.keySecretLabel}
              <input type={spec.isOffline ? 'text' : 'password'} value={gwKeySecret} onChange={(e) => setGwKeySecret(e.target.value)} placeholder={isEditMode && !spec.isOffline ? 'Leave blank to keep encrypted secret' : ''} autoComplete="new-password" className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 font-mono text-xs" />
            </label>
            <label className="text-xs font-medium">
              {spec.credentialLabels.webhookSecretLabel}
              <input type="password" value={gwWebhookSecret} onChange={(e) => setGwWebhookSecret(e.target.value)} placeholder={isEditMode ? 'Leave blank to keep stored secret' : ''} autoComplete="new-password" className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 font-mono text-xs" />
            </label>
          </>
        )}

        {activeProv === 'upi_qr' && (
          <label className="md:col-span-2 lg:col-span-3 text-xs font-medium">
            Upload Your UPI QR Code Image (PNG/JPEG/WebP, max 5 MB)
            <div className="mt-1 flex flex-wrap items-center gap-3">
              <input type="file" accept="image/png,image/jpeg,image/webp" onChange={(e) => void handleTenantQrUpload(e)} className="text-xs" />
              {uploadingTenantQr && <span className="text-xs text-muted-foreground">Uploading...</span>}
              {gwQrPath && <span className="font-mono text-xs text-[#006B5C]">QR image ready ✓</span>}
            </div>
          </label>
        )}

        {spec.isOffline && (
          <label className="md:col-span-2 lg:col-span-3 text-xs font-medium">
            Customer Instructions
            <input value={gwInstructions} onChange={(e) => setGwInstructions(e.target.value)} placeholder="Shown to your customers during payment (never enter secrets)" className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-xs" />
          </label>
        )}
      </>
    );
  }

  return (
    <div className="space-y-6 p-4 sm:p-6">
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
          disabled={isBusy}
          onClick={() => void runAction('refresh', 'Refreshing workspace payments...', loadAll, 'Workspace payments refreshed.')}
          className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-card px-3 py-1.5 text-xs font-medium text-foreground hover:bg-muted disabled:opacity-60"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${busyKey === 'refresh' ? 'animate-spin' : ''}`} aria-hidden="true" />
          Refresh
        </button>
      </div>

      {/* Clear separation banner */}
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
        <span className="font-mono text-[11px]">{platformBilling?.platformInvoices.length ?? 0} BizVoxa invoices (read-only)</span>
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

      <AdminFeedbackBanner feedback={feedback} onDismiss={clearFeedback} />

      {/* INTENTS & LINKS TAB */}
      {tab === 'overview' && (
        <section className="rounded-xl border border-border bg-card p-5 space-y-5">
          <div>
            <h2 className="text-base font-semibold text-foreground">Create Payment Intent / Link (All 9 Providers)</h2>
            <p className="mt-0.5 text-xs text-muted-foreground">
              Auto-selects your connected active account for the chosen gateway and launches live checkout or generates a customer link.
              {purposeType !== 'manual' && purposeId && (
                <span className="ml-1.5 inline-flex items-center rounded-full bg-[#E6F4EE] px-2 py-0.5 font-mono text-[10px] font-semibold text-[#00473D]">
                  Linked: {purposeType} #{purposeId.slice(0, 8).toUpperCase()}
                </span>
              )}
            </p>
          </div>

          <form onSubmit={(e) => void handleCreateLink(e)} className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <label className="text-xs font-medium text-foreground">Customer Name *
              <input required minLength={2} value={customerName} onChange={(e) => setCustomerName(e.target.value)} placeholder="e.g. Priya Sharma" className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm" />
            </label>
            <label className="text-xs font-medium text-foreground">Customer Email (optional)
              <input type="email" value={customerEmail} onChange={(e) => setCustomerEmail(e.target.value)} placeholder="customer@example.com" className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm" />
            </label>
            <label className="text-xs font-medium text-foreground">Customer Phone (optional)
              <input type="tel" value={customerPhone} onChange={(e) => setCustomerPhone(e.target.value)} placeholder="+91 98000 00000" className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm" />
            </label>
            <label className="text-xs font-medium text-foreground">Amount ({getCurrencySymbol(currency, currencies)} · {currency})
              <input type="number" min={1} step="0.01" value={amountInr} onChange={(e) => setAmountInr(e.target.value)} className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm" />
            </label>
            <label className="text-xs font-medium text-foreground">Currency
              <div className="mt-1">
                <CurrencySelector value={currency} onChange={setCurrency} ariaLabel="Payment link currency" className="w-full rounded-md border border-border bg-background px-3 py-2 font-mono text-sm" />
              </div>
            </label>
            <label className="text-xs font-medium text-foreground">Payment Method / Gateway
              <select value={provider} onChange={(e) => { setProvider(e.target.value as PaymentProvider); setSelectedConnId(''); }} className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm">
                {ALL_PAYMENT_PROVIDERS.map((p) => <option key={p} value={p}>{GATEWAY_REGISTRY[p].name}</option>)}
              </select>
            </label>
            <label className="text-xs font-medium text-foreground">Connected Account
              <select value={selectedConnId} onChange={(e) => setSelectedConnId(e.target.value)} className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm">
                <option value="">{matchingConns.length > 0 ? 'Auto-select best active account' : 'None connected yet'}</option>
                {matchingConns.map((c) => (
                  <option key={c.id} value={c.id}>{formatGatewayOptionLabel(c.display_label, c.environment)}</option>
                ))}
              </select>
            </label>
            {GATEWAY_REGISTRY[provider].isOffline ? (
              <label className="text-xs font-medium text-foreground">Customer UTR / Cash Note
                <input value={offlineRef} onChange={(e) => setOfflineRef(e.target.value)} placeholder="Queued for human verification" className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm" />
              </label>
            ) : (
              <div className="flex items-end sm:col-span-1 lg:col-span-2">
                <button type="submit" disabled={isBusy} className="inline-flex w-full items-center justify-center gap-1.5 rounded-md bg-[#006B5C] px-4 py-2 text-sm font-semibold text-white hover:opacity-95 disabled:opacity-60 sm:w-auto">
                  {busyKey === 'pay:link' && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
                  Create &amp; Launch Checkout
                </button>
              </div>
            )}
            {GATEWAY_REGISTRY[provider].isOffline && (() => {
              const activeConn = matchingConns.find((c) => c.id === selectedConnId) ?? matchingConns[0];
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
                  <div className="sm:col-span-2 lg:col-span-3 flex flex-wrap items-center justify-between gap-2">
                    <p className="text-xs text-muted-foreground">Offline methods always enter <code>offline_awaiting_verification</code> until verified by staff.</p>
                    <button type="submit" disabled={isBusy} className="inline-flex items-center gap-1.5 rounded-md bg-[#006B5C] px-4 py-2 text-sm font-semibold text-white disabled:opacity-60">
                      {busyKey === 'pay:link' && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
                      Queue Offline Payment
                    </button>
                  </div>
                </>
              );
            })()}
          </form>

          <div className="overflow-x-auto rounded-lg border border-border">
            <table className="w-full min-w-[720px] text-left text-xs">
              <thead className="border-b border-border bg-muted/40 uppercase text-muted-foreground">
                <tr>
                  <th className="px-3.5 py-2.5">Reference</th>
                  <th className="px-3.5 py-2.5">Gateway</th>
                  <th className="px-3.5 py-2.5">Amount</th>
                  <th className="px-3.5 py-2.5">Status</th>
                  <th className="px-3.5 py-2.5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/60">
                {intents.length === 0 ? (
                  <tr><td colSpan={5} className="px-4 py-6 text-center text-muted-foreground">No payment intents recorded yet.</td></tr>
                ) : intents.map((p) => {
                  const isSettled = ['paid', 'offline_verified', 'refunded', 'partially_refunded'].includes(p.status);
                  const canVerify = !isSettled && p.status !== 'offline_awaiting_verification' && Boolean(p.provider_reference_id);
                  return (
                    <tr key={p.id}>
                      <td className="px-3.5 py-2.5">
                        <p className="font-mono font-semibold text-foreground">{p.id.slice(0, 8).toUpperCase()}</p>
                        <p className="text-[11px] text-muted-foreground">{p.purpose_type}</p>
                        {p.last_error_message && <p className="mt-0.5 max-w-xs text-[10px] text-[#BA1A1A]">{p.last_error_message}</p>}
                      </td>
                      <td className="px-3.5 py-2.5">
                        <p className="font-semibold">{p.connection_label ?? (p.provider ? GATEWAY_REGISTRY[p.provider]?.name : 'Manual')}</p>
                        {p.environment && <span className="font-mono text-[10px] uppercase text-muted-foreground">{p.environment}</span>}
                      </td>
                      <td className="px-3.5 py-2.5 font-mono font-semibold">{formatMinor(p.amount_minor, p.currency)}</td>
                      <td className="px-3.5 py-2.5"><span className="rounded-full bg-muted px-2 py-0.5 font-mono text-[11px] font-semibold">{p.status}</span></td>
                      <td className="px-3.5 py-2.5">
                        <div className="flex flex-wrap items-center justify-end gap-1.5">
                          {p.checkout_url && !isSettled && (
                            <>
                              <button
                                type="button"
                                onClick={() => { void navigator.clipboard?.writeText(p.checkout_url!); setFeedback({ tone: 'ok', text: 'Copied checkout payment link.' }); }}
                                className="inline-flex items-center gap-1 rounded border border-border px-2 py-1 hover:bg-muted"
                              >
                                <Copy className="h-3 w-3" />Copy
                              </button>
                              <a href={p.checkout_url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 rounded border border-[#006B5C]/40 bg-[#E6F4EE]/60 px-2 py-1 font-semibold text-[#00473D]">
                                <ExternalLink className="h-3 w-3" />Open
                              </a>
                            </>
                          )}
                          {canVerify && (
                            <button type="button" disabled={isBusy} onClick={() => void verifyIntentStatus(p)} className="inline-flex items-center gap-1 rounded border border-border px-2 py-1 hover:bg-muted disabled:opacity-50">
                              <RefreshCw className={`h-3 w-3 ${busyKey === `pay:verify:${p.id}` ? 'animate-spin' : ''}`} />Verify
                            </button>
                          )}
                          {isSettled && (
                            <a href={`/api/payments/receipt/${encodeURIComponent(p.id)}?format=pdf`} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 rounded bg-[#006B5C] px-2 py-1 font-semibold text-white">
                              <FileDown className="h-3 w-3" />Receipt PDF
                            </a>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* MY GATEWAYS TAB */}
      {tab === 'gateways' && (
        <div className="space-y-6">
          {!editingGw && (
            <form onSubmit={(e) => void handleSaveGateway(e)} className="grid gap-3 rounded-xl border border-border bg-card p-5 md:grid-cols-2 lg:grid-cols-3">
              <h2 className="md:col-span-2 lg:col-span-3 flex items-center gap-1.5 text-sm font-bold">
                <Plus className="h-4 w-4 text-[#006B5C]" aria-hidden="true" />
                Connect Your Own Merchant Gateway (All 9 Supported Options)
              </h2>
              {renderGatewayFormFields(false)}
              <div className="md:col-span-2 lg:col-span-3 flex justify-end">
                <button type="submit" disabled={isBusy} className="inline-flex items-center gap-1.5 rounded-md bg-[#006B5C] px-4 py-2 text-xs font-semibold text-white disabled:opacity-60">
                  {busyKey === 'gw:save' && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
                  Save Encrypted Gateway
                </button>
              </div>
            </form>
          )}

          {gwProvider === 'payglocal' && !editingGw && <PayGlocalSetupGuide />}

          <div className="overflow-x-auto rounded-xl border border-border bg-card" tabIndex={0} aria-label="Workspace connected payment gateways">
            <table className="w-full min-w-[740px] text-left text-xs">
              <thead className="border-b border-border bg-muted/40 uppercase text-muted-foreground">
                <tr><th className="px-4 py-2.5">Gateway</th><th className="px-4 py-2.5">Mode</th><th className="px-4 py-2.5">Webhook URL</th><th className="px-4 py-2.5">Health &amp; Status</th><th className="px-4 py-2.5 text-right">Actions</th></tr>
              </thead>
              <tbody className="divide-y divide-border/60">
                {gateways.length === 0 ? (
                  <tr><td colSpan={5} className="px-4 py-6 text-center text-muted-foreground">No workspace gateways connected yet. Use the form above to connect your first merchant account.</td></tr>
                ) : gateways.map((g) => (
                  <tr key={g.id}>
                    <td className="px-4 py-2.5">
                      <p className="font-semibold text-foreground">{g.display_label}</p>
                      <p className="font-mono text-[11px] text-muted-foreground">{GATEWAY_REGISTRY[g.provider]?.name ?? g.provider}</p>
                      {typeof g.public_config?.accountMasked === 'string' && <p className="font-mono text-[11px] text-muted-foreground">Acct: {g.public_config.accountMasked}</p>}
                      {typeof g.public_config?.vpa === 'string' && g.public_config.vpa && <p className="font-mono text-[11px] text-muted-foreground">VPA: {g.public_config.vpa}</p>}
                    </td>
                    <td className="px-4 py-2.5 font-mono uppercase">{g.environment}</td>
                    <td className="px-4 py-2.5">
                      {g.webhook_url_hint ? (
                        <button type="button" onClick={() => { void navigator.clipboard?.writeText(`${window.location.origin}${g.webhook_url_hint}`); setFeedback({ tone: 'ok', text: `Copied webhook URL for ${g.display_label}.` }); }} className="inline-flex items-center gap-1 rounded border border-border px-2 py-1 hover:bg-muted">
                          <Copy className="h-3 w-3" aria-hidden="true" />Copy URL
                        </button>
                      ) : <span className="text-muted-foreground">Manual verify</span>}
                    </td>
                    <td className="px-4 py-2.5 space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className={`rounded-full px-2 py-0.5 font-mono text-[10px] font-semibold ${g.is_active ? 'bg-[#E6F4EE] text-[#00473D]' : 'bg-muted text-muted-foreground'}`}>
                          {g.is_active ? 'enabled' : 'disabled'}
                        </span>
                        <HealthBadge status={g.health_status} />
                      </div>
                      {g.last_tested_at && <p className="text-[10px] text-muted-foreground">Tested: {new Date(g.last_tested_at).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })}</p>}
                      {g.last_error && <p className="max-w-xs text-[10px] text-[#BA1A1A]">{g.last_error}</p>}
                    </td>
                    <td className="px-4 py-2.5">
                      <div className="flex flex-wrap items-center justify-end gap-1.5">
                        <button type="button" disabled={isBusy} onClick={() => void testTenantGateway(g)} className="inline-flex items-center gap-1 rounded border border-[#006B5C]/40 bg-[#E6F4EE]/60 px-2 py-1 text-[11px] font-semibold text-[#00473D] disabled:opacity-50">
                          {busyKey === `gw:test:${g.id}` ? <Loader2 className="h-3 w-3 animate-spin" /> : <Stethoscope className="h-3 w-3" aria-hidden="true" />}Test
                        </button>
                        <button type="button" disabled={isBusy} onClick={() => hydrateGatewayForEdit(g)} className="inline-flex items-center gap-1 rounded border border-border px-2 py-1 hover:bg-muted">
                          <Pencil className="h-3 w-3" aria-hidden="true" />Edit
                        </button>
                        <button type="button" disabled={isBusy} onClick={() => void toggleGateway(g)} className="rounded border border-border px-2 py-1 hover:bg-muted">{g.is_active ? 'Disable' : 'Enable'}</button>
                        <button type="button" disabled={isBusy} aria-label={`Delete ${g.display_label}`} onClick={() => setDeleteTargetGw(g)} className="rounded border border-border p-1 text-[#BA1A1A] hover:bg-muted"><Trash2 className="h-3.5 w-3.5" aria-hidden="true" /></button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* CUSTOMER PLANS TAB */}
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
            <button type="submit" disabled={isBusy} className="rounded-md bg-[#006B5C] px-4 py-2 text-xs font-semibold text-white disabled:opacity-60">Save Plan</button>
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

      {/* OFFLINE & REFUNDS TAB */}
      {tab === 'offline-refunds' && (
        <div className="grid gap-6 lg:grid-cols-2">
          <div className="rounded-xl border border-border bg-card p-5">
            <h2 className="text-sm font-bold">Offline Claims — Human Verification Only ({offlineClaims.length})</h2>
            <p className="mt-1 text-xs text-muted-foreground">Bank transfers, UPI QR &amp; cash never auto-approve from customer screenshots.</p>
            <ul className="mt-3 divide-y divide-border text-xs">
              {offlineClaims.length === 0 ? (
                <li className="py-3 text-muted-foreground">No offline payment claims awaiting review.</li>
              ) : offlineClaims.map((c) => (
                <li key={c.id} className="space-y-2 py-3">
                  <div className="flex items-center justify-between">
                    <span className="font-mono font-semibold">{c.method} · {formatMinor(c.claimed_amount_minor, c.currency)}</span>
                    <span className="rounded bg-muted px-2 py-0.5 font-mono text-[11px]">{c.status}</span>
                  </div>
                  {c.reference_note && <p className="text-muted-foreground">{c.reference_note}</p>}
                  {c.status === 'offline_awaiting_verification' && (
                    <div className="flex flex-wrap gap-1.5">
                      <input value={claimNotes[c.id] ?? ''} onChange={(e) => setClaimNotes((p) => ({ ...p, [c.id]: e.target.value }))} placeholder="Verified UTR / receipt #" className="flex-1 rounded border border-border bg-background px-2 py-1 text-xs" />
                      <button type="button" disabled={isBusy} onClick={() => void verifyOfflineClaim(c, 'approve')} className="inline-flex items-center gap-1 rounded bg-[#006B5C] px-2.5 py-1 font-semibold text-white"><CheckCircle2 className="h-3 w-3" aria-hidden="true" />Approve</button>
                      <button type="button" disabled={isBusy} onClick={() => void verifyOfflineClaim(c, 'reject')} className="inline-flex items-center gap-1 rounded border border-border px-2.5 py-1 text-[#BA1A1A]"><XCircle className="h-3 w-3" aria-hidden="true" />Reject</button>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          </div>

          <div className="space-y-4 rounded-xl border border-border bg-card p-5">
            <h2 className="text-sm font-bold">Issue Refund ({refunds.length})</h2>
            <p className="text-xs text-muted-foreground">Executes live API refunds automatically for captured Razorpay &amp; Stripe payments; other gateways are logged for manual processing.</p>
            <form onSubmit={(e) => void handleCreateRefund(e)} className="grid gap-2.5">
              <select aria-label="Verified paid intent to refund" required value={refundIntentId} onChange={(e) => setRefundIntentId(e.target.value)} className="rounded-md border border-border bg-background px-3 py-2 text-xs">
                <option value="">Select verified paid intent...</option>
                {paidIntents.map((i) => <option key={i.id} value={i.id}>{i.id.slice(0, 8).toUpperCase()} · {formatMinor(i.amount_paid_minor || i.amount_minor, i.currency)}</option>)}
              </select>
              <input required type="number" min={0.01} step="0.01" value={refundAmount} onChange={(e) => setRefundAmount(e.target.value)} placeholder={`Refund amount${selectedRefundIntent ? ` (${selectedRefundIntent.currency})` : ''}`} className="rounded-md border border-border bg-background px-3 py-2 text-xs" />
              <input required minLength={3} value={refundReason} onChange={(e) => setRefundReason(e.target.value)} placeholder="Reason for refund" className="rounded-md border border-border bg-background px-3 py-2 text-xs" />
              <button type="submit" disabled={isBusy} className="inline-flex items-center justify-center gap-1.5 rounded-md bg-[#101828] px-4 py-2 text-xs font-semibold text-white disabled:opacity-60">
                {busyKey === 'refund:create' && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                Submit Refund
              </button>
            </form>
            <ul className="divide-y divide-border text-xs">
              {refunds.map((r) => (
                <li key={r.id} className="flex items-center justify-between py-2">
                  <div>
                    <p className="font-mono font-semibold">{formatMinor(r.amount_minor, r.currency)}</p>
                    <p className="text-muted-foreground">{r.reason}{r.provider_refund_id ? ` · ${r.provider_refund_id}` : ''}</p>
                  </div>
                  <span className="rounded bg-muted px-2 py-0.5 font-mono text-[11px]">{r.status}</span>
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}

      {/* GST INVOICES TAB */}
      {tab === 'invoices' && (
        <section className="rounded-xl border border-border bg-card p-5">
          <h2 className="flex items-center gap-2 text-base font-semibold text-foreground"><FileText className="h-4 w-4 text-[#006B5C]" aria-hidden="true" />GST-Ready Invoices ({invoices.length})</h2>
          <form onSubmit={(e) => void handleIssueInvoice(e)} className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <label className="text-xs font-medium text-foreground sm:col-span-2 lg:col-span-3">Customer / legal name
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
            <button type="submit" disabled={isBusy} className="rounded-md bg-[#006B5C] px-4 py-2 text-sm font-semibold text-white disabled:opacity-60">Issue invoice</button>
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

      {/* Edit Gateway Popup Modal */}
      <AdminModal
        open={Boolean(editingGw)}
        onClose={resetGatewayForm}
        title={`Edit Gateway · ${editingGw?.display_label ?? ''}`}
        subtitle="Leave secret fields blank to preserve your existing encrypted credentials."
        size="xl"
        busy={isBusy}
        footer={
          <>
            <button type="button" onClick={resetGatewayForm} className="rounded-lg border border-border bg-card px-4 py-2 text-xs font-semibold">Cancel</button>
            <button type="submit" form="edit-tenant-gw-form" disabled={isBusy} className="inline-flex items-center gap-1.5 rounded-lg bg-[#006B5C] px-4 py-2 text-xs font-semibold text-white disabled:opacity-60">
              {busyKey === 'gw:save' && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              Update Encrypted Gateway
            </button>
          </>
        }
      >
        <form id="edit-tenant-gw-form" onSubmit={(e) => void handleSaveGateway(e)} className="grid gap-3 md:grid-cols-2 lg:grid-cols-3">
          {renderGatewayFormFields(true)}
        </form>
        {editingGw?.provider === 'payglocal' && <div className="mt-4"><PayGlocalSetupGuide /></div>}
      </AdminModal>

      {/* Delete Gateway Confirmation Modal */}
      <AdminModal
        open={Boolean(deleteTargetGw)}
        onClose={() => setDeleteTargetGw(null)}
        title="Remove Workspace Gateway"
        size="sm"
        role="alertdialog"
        tone="danger"
        busy={isBusy}
        footer={
          <>
            <button type="button" onClick={() => setDeleteTargetGw(null)} className="rounded-lg border border-border px-4 py-2 text-xs font-semibold">Cancel</button>
            <button type="button" disabled={isBusy} onClick={() => void confirmDeleteGateway()} className="rounded-lg bg-[#BA1A1A] px-4 py-2 text-xs font-semibold text-white">Confirm Delete</button>
          </>
        }
      >
        <p className="text-xs">
          Permanently remove <strong>{deleteTargetGw?.display_label}</strong> ({deleteTargetGw ? GATEWAY_REGISTRY[deleteTargetGw.provider]?.name : ''})? Historical transactions remain intact for audit &amp; receipts.
        </p>
      </AdminModal>
    </div>
  );
}
