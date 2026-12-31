'use client';

import { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  Copy,
  ExternalLink,
  Eye,
  FileDown,
  Landmark,
  Loader2,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  Stethoscope,
  Trash2,
  Undo2,
  X,
  XCircle,
} from 'lucide-react';
import { AdminFeedbackBanner, ConfirmActionBar, readApiJson, useAdminAction } from './admin-ui';
import { GATEWAY_REGISTRY, ALL_PAYMENT_PROVIDERS } from '@/lib/payments/registry';
import type { PaymentProvider } from '@/lib/payments/adapter';
import { useGlobalConfig } from '@/components/bizvoxa/global-config-provider';
import { CurrencySelector } from '@/components/bizvoxa/currency-selector';
import { toMinorUnits } from '@/lib/currency/global';
import {
  EMPTY_PAYGLOCAL_FORM,
  PayGlocalConfigFields,
  PayGlocalSetupGuide,
  buildPayGlocalPublicConfig,
  hydratePayGlocalForm,
  type PayGlocalFormState,
} from '@/components/bizvoxa/payglocal-config-section';
import { StatusPill, formatDateTime, type TenantRow } from './types';

interface PlatformGatewayRow {
  id: string;
  provider: PaymentProvider;
  environment: 'sandbox' | 'live';
  display_label: string;
  public_config: Record<string, unknown>;
  webhook_url_hint: string | null;
  is_active: boolean;
  is_default: boolean;
  health_status?: string;
  last_tested_at?: string | null;
  last_error?: string | null;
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

function HealthBadge({ status }: { status?: string }) {
  const s = status ?? 'configured';
  const map: Record<string, { label: string; cls: string }> = {
    operational: { label: 'Operational', cls: 'bg-[#E6F4EE] text-[#00473D]' },
    connected: { label: 'Connected', cls: 'bg-[#EEF3FF] text-[#1D4ED8]' },
    configured: { label: 'Configured (untested)', cls: 'bg-muted text-foreground' },
    configuration_invalid: { label: 'Configuration Invalid', cls: 'bg-[#FFEDE9] text-[#5D1807]' },
    disconnected: { label: 'Disconnected', cls: 'bg-amber-500/15 text-amber-900 dark:text-amber-300' },
    error: { label: 'Payment Processing Error', cls: 'bg-[#FFEDE9] text-[#5D1807]' },
  };
  const info = map[s] ?? { label: s, cls: 'bg-muted text-muted-foreground' };
  return (
    <span className={`inline-flex rounded-full px-2 py-0.5 text-[10px] font-semibold whitespace-nowrap ${info.cls}`}>
      {info.label}
    </span>
  );
}

interface PlatformIntentRow {
  id: string;
  tenant_id: string;
  tenantName: string;
  tenantSlug?: string;
  tenantActivationStatus?: string | null;
  ownerEmail?: string;
  ownerName?: string;
  planName?: string | null;
  billing_interval?: string | null;
  submissionRef?: string;
  verifiedByEmail?: string | null;
  verified_at?: string | null;
  proofSignedUrl?: string | null;
  rejection_reason?: string | null;
  provider: string;
  purpose: string;
  amount_minor: number;
  amount_paid_minor: number;
  currency: string;
  status: string;
  payment_proof_path?: string | null;
  is_activation_payment?: boolean;
  offline_reference_note: string | null;
  created_at: string;
  history?: Array<{ id: string; action: string; actorEmail: string; metadata: unknown; created_at: string }>;
}

interface PlatformInvoiceRow {
  id: string;
  tenantName: string;
  invoice_number: string;
  total_minor: number;
  currency: string;
  status: string;
  issued_at: string;
}

interface FeeRuleRow {
  id: string;
  code: string;
  name: string;
  revenue_stream: string;
  fee_type: 'fixed_minor' | 'percent_bps';
  fee_value: number;
  currency: string;
  is_active: boolean;
  notes: string;
}

interface PlatformRefundRow {
  id: string;
  intent_id: string;
  amount_minor: number;
  currency: string;
  reason: string;
  status: string;
  created_at: string;
}

interface PlanOption {
  id: string;
  code: string;
  name: string;
}

export function PlatformGatewaysPanel() {
  const { currencies, defaultCurrency, formatMinor } = useGlobalConfig();
  const [gateways, setGateways] = useState<PlatformGatewayRow[]>([]);
  const [tenants, setTenants] = useState<TenantRow[]>([]);
  const [plans, setPlans] = useState<PlanOption[]>([]);
  const [collectedByCurrency, setCollectedByCurrency] = useState<Record<string, number>>({});
  const [pendingCount, setPendingCount] = useState(0);
  const [intents, setIntents] = useState<PlatformIntentRow[]>([]);
  const [intentsTotal, setIntentsTotal] = useState(0);
  const [invoices, setInvoices] = useState<PlatformInvoiceRow[]>([]);
  const [refunds, setRefunds] = useState<PlatformRefundRow[]>([]);
  const [feeRules, setFeeRules] = useState<FeeRuleRow[]>([]);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [confirmDeleteRule, setConfirmDeleteRule] = useState<FeeRuleRow | null>(null);
  const { busyKey, isBusy, feedback, setFeedback, clearFeedback, runAction } = useAdminAction();

  // Payment Approvals filters / sorting / pagination
  const [q, setQ] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [providerFilter, setProviderFilter] = useState('all');
  const [sort, setSort] = useState<'newest' | 'oldest' | 'amount_desc' | 'amount_asc'>('newest');
  const [page, setPage] = useState(1);
  const limit = 20;

  // Inspect / Edit / Delete approval record
  const [viewIntent, setViewIntent] = useState<PlatformIntentRow | null>(null);
  const [editIntent, setEditIntent] = useState<PlatformIntentRow | null>(null);
  const [editIntentRef, setEditIntentRef] = useState('');
  const [editIntentAmount, setEditIntentAmount] = useState('');
  const [editIntentStatus, setEditIntentStatus] = useState('');
  const [editIntentReason, setEditIntentReason] = useState('');
  const [deleteIntentTarget, setDeleteIntentTarget] = useState<PlatformIntentRow | null>(null);
  const [forceDeletePaid, setForceDeletePaid] = useState(false);

  // Add / Edit Gateway form state
  const [editingGatewayId, setEditingGatewayId] = useState<string | null>(null);
  const [provider, setProvider] = useState<PaymentProvider>('razorpay');
  const [env, setEnv] = useState<'sandbox' | 'live'>('sandbox');
  const [label, setLabel] = useState('');
  const [keyId, setKeyId] = useState('');
  const [pgForm, setPgForm] = useState<PayGlocalFormState>(EMPTY_PAYGLOCAL_FORM);
  const [keySecret, setKeySecret] = useState('');
  const [webhookSecret, setWebhookSecret] = useState('');
  const [bankHolder, setBankHolder] = useState('');
  const [bankName, setBankName] = useState('');
  const [bankAccountNumber, setBankAccountNumber] = useState('');
  const [bankIfsc, setBankIfsc] = useState('');
  const [bankBranch, setBankBranch] = useState('');
  const [bankUpiId, setBankUpiId] = useState('');
  const [upiVpa, setUpiVpa] = useState('');
  const [upiPayee, setUpiPayee] = useState('BizVoxa');
  const [bankInstructions, setBankInstructions] = useState('');
  const [qrStoragePath, setQrStoragePath] = useState('');
  const [uploadingQr, setUploadingQr] = useState(false);
  const [isDefault, setIsDefault] = useState(false);

  // Create platform invoice / manual approval request state
  const [invTenantId, setInvTenantId] = useState('');
  const [invPlanId, setInvPlanId] = useState('');
  const [invInterval, setInvInterval] = useState<'monthly' | 'annual'>('monthly');
  const [invIsActivation, setInvIsActivation] = useState(false);
  const [invProvider, setInvProvider] = useState<PaymentProvider>('upi_qr');
  const [invPurpose, setInvPurpose] = useState<'subscription' | 'addon' | 'setup_fee' | 'commission' | 'custom'>('subscription');
  const [invAmountMajor, setInvAmountMajor] = useState('');
  const [invCurrency, setInvCurrency] = useState(defaultCurrency);
  const [invNote, setInvNote] = useState('');

  // Fee rule form state
  const [ruleCode, setRuleCode] = useState('');
  const [ruleName, setRuleName] = useState('');
  const [ruleStream, setRuleStream] = useState<'subscription' | 'addon' | 'setup_fee' | 'commission' | 'overage'>('commission');
  const [ruleType, setRuleType] = useState<'fixed_minor' | 'percent_bps'>('percent_bps');
  const [ruleValue, setRuleValue] = useState('0');
  const [ruleActive, setRuleActive] = useState(false);
  const [ruleNotes, setRuleNotes] = useState('');

  // Verification reason input map per intent
  const [actionNotes, setActionNotes] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    const qs = new URLSearchParams({
      q,
      status: statusFilter,
      provider: providerFilter,
      sort,
      page: String(page),
      limit: String(limit),
    });
    const [gRes, rRes, tRes, pRes] = await Promise.all([
      fetch('/api/admin/platform-gateways', { cache: 'no-store' }),
      fetch(`/api/admin/platform-revenue?${qs.toString()}`, { cache: 'no-store' }),
      fetch('/api/admin/tenants', { cache: 'no-store' }),
      fetch('/api/admin/plans', { cache: 'no-store' }),
    ]);
    if (gRes.ok) setGateways(((await gRes.json()) as { data?: PlatformGatewayRow[] }).data ?? []);
    if (rRes.ok) {
      const b = (await rRes.json()) as {
        collectedByCurrency?: Record<string, number>;
        pendingCount?: number;
        intentsTotal?: number;
        intents?: PlatformIntentRow[];
        invoices?: PlatformInvoiceRow[];
        refunds?: PlatformRefundRow[];
        feeRules?: FeeRuleRow[];
      };
      setCollectedByCurrency(b.collectedByCurrency ?? {});
      setPendingCount(b.pendingCount ?? 0);
      setIntentsTotal(b.intentsTotal ?? 0);
      setIntents(b.intents ?? []);
      setInvoices(b.invoices ?? []);
      setRefunds(b.refunds ?? []);
      setFeeRules(b.feeRules ?? []);
    }
    if (tRes.ok) setTenants(((await tRes.json()) as { data?: TenantRow[] }).data ?? []);
    if (pRes.ok) setPlans(((await pRes.json()) as { data?: PlanOption[] }).data ?? []);
  }, [page, providerFilter, q, sort, statusFilter]);

  useEffect(() => {
    let cancelled = false;
    async function init() {
      const qs = new URLSearchParams({
        q,
        status: statusFilter,
        provider: providerFilter,
        sort,
        page: String(page),
        limit: String(limit),
      });
      const [gRes, rRes, tRes, pRes] = await Promise.all([
        fetch('/api/admin/platform-gateways', { cache: 'no-store' }),
        fetch(`/api/admin/platform-revenue?${qs.toString()}`, { cache: 'no-store' }),
        fetch('/api/admin/tenants', { cache: 'no-store' }),
        fetch('/api/admin/plans', { cache: 'no-store' }),
      ]);
      if (cancelled) return;
      if (gRes.ok) setGateways(((await gRes.json()) as { data?: PlatformGatewayRow[] }).data ?? []);
      if (rRes.ok) {
        const b = (await rRes.json()) as {
          collectedByCurrency?: Record<string, number>;
          pendingCount?: number;
          intentsTotal?: number;
          intents?: PlatformIntentRow[];
          invoices?: PlatformInvoiceRow[];
          refunds?: PlatformRefundRow[];
          feeRules?: FeeRuleRow[];
        };
        setCollectedByCurrency(b.collectedByCurrency ?? {});
        setPendingCount(b.pendingCount ?? 0);
        setIntentsTotal(b.intentsTotal ?? 0);
        setIntents(b.intents ?? []);
        setInvoices(b.invoices ?? []);
        setRefunds(b.refunds ?? []);
        setFeeRules(b.feeRules ?? []);
      }
      if (tRes.ok) setTenants(((await tRes.json()) as { data?: TenantRow[] }).data ?? []);
      if (pRes.ok) setPlans(((await pRes.json()) as { data?: PlanOption[] }).data ?? []);
    }
    void init();
    return () => { cancelled = true; };
  }, [page, providerFilter, q, sort, statusFilter]);

  const spec = GATEWAY_REGISTRY[provider];

  function resetGatewayForm() {
    setEditingGatewayId(null);
    setLabel(''); setKeyId(''); setPgForm(EMPTY_PAYGLOCAL_FORM); setKeySecret(''); setWebhookSecret('');
    setBankHolder(''); setBankName(''); setBankAccountNumber(''); setBankIfsc(''); setBankBranch(''); setBankUpiId('');
    setUpiVpa(''); setUpiPayee('BizVoxa'); setBankInstructions(''); setQrStoragePath(''); setIsDefault(false);
  }

  function startEditGateway(g: PlatformGatewayRow) {
    const cfg = g.public_config ?? {};
    setEditingGatewayId(g.id);
    setProvider(g.provider);
    setEnv(g.environment);
    setLabel(g.display_label);
    setIsDefault(g.is_default);
    setKeyId(typeof cfg.merchantId === 'string' ? cfg.merchantId : '');
    setPgForm(g.provider === 'payglocal' ? hydratePayGlocalForm(cfg) : EMPTY_PAYGLOCAL_FORM);
    setKeySecret(''); setWebhookSecret('');
    setBankHolder(typeof cfg.accountHolder === 'string' ? cfg.accountHolder : '');
    setBankName(typeof cfg.bankName === 'string' ? cfg.bankName : '');
    setBankAccountNumber(typeof cfg.accountNumber === 'string' ? cfg.accountNumber : '');
    setBankIfsc(typeof cfg.ifscCode === 'string' ? cfg.ifscCode : (typeof cfg.ifscOrSwift === 'string' ? cfg.ifscOrSwift : ''));
    setBankBranch(typeof cfg.branchName === 'string' ? cfg.branchName : '');
    setBankUpiId(typeof cfg.upiId === 'string' ? cfg.upiId : '');
    setUpiVpa(typeof cfg.vpa === 'string' ? cfg.vpa : '');
    setUpiPayee(typeof cfg.payeeName === 'string' ? cfg.payeeName : 'BizVoxa');
    setBankInstructions(typeof cfg.instructions === 'string' ? cfg.instructions : '');
    setQrStoragePath(typeof cfg.qrStoragePath === 'string' ? cfg.qrStoragePath : '');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  async function handleQrUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploadingQr(true);
    setFeedback({ tone: 'loading', text: 'Uploading and verifying UPI QR image...' });
    try {
      const fd = new FormData();
      fd.append('purpose', 'platform_qr');
      fd.append('file', file);
      const res = await fetch('/api/payments/media', { method: 'POST', body: fd });
      const body = await readApiJson<{ error?: string; path?: string }>(res, 'QR upload failed');
      if (!body.path) throw new Error('QR upload did not return a storage path.');
      setQrStoragePath(body.path);
      setFeedback({ tone: 'ok', text: 'UPI QR image uploaded securely (PNG/JPEG/WebP verified).' });
    } catch (err) {
      setFeedback({ tone: 'err', text: err instanceof Error ? err.message : 'QR upload failed.' });
    } finally {
      setUploadingQr(false);
    }
  }

  async function handleSaveGateway(e: React.FormEvent) {
    e.preventDefault();
    let publicConfig: Record<string, unknown> = {};
    if (provider === 'upi_qr') {
      publicConfig.vpa = upiVpa.trim();
      publicConfig.payeeName = upiPayee.trim() || 'BizVoxa';
      if (qrStoragePath) publicConfig.qrStoragePath = qrStoragePath;
      if (bankInstructions.trim()) publicConfig.instructions = bankInstructions.trim();
    } else if (provider === 'bank_transfer') {
      publicConfig.accountHolder = bankHolder.trim();
      publicConfig.bankName = bankName.trim();
      publicConfig.accountNumber = bankAccountNumber.trim();
      publicConfig.ifscCode = bankIfsc.trim().toUpperCase();
      publicConfig.branchName = bankBranch.trim();
      if (bankUpiId.trim()) publicConfig.upiId = bankUpiId.trim();
      if (bankInstructions.trim()) publicConfig.instructions = bankInstructions.trim();
    } else if (provider === 'payglocal') {
      publicConfig = buildPayGlocalPublicConfig(pgForm);
    } else if (spec.isOffline && bankInstructions.trim()) {
      publicConfig.instructions = bankInstructions.trim();
    }

    const resData = await runAction(
      'gw:save',
      editingGatewayId ? `Updating platform gateway "${spec.name}"...` : `Saving platform gateway "${spec.name}"...`,
      async () => {
        const res = await fetch('/api/admin/platform-gateways', {
          method: editingGatewayId ? 'PATCH' : 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(
            editingGatewayId
              ? {
                  id: editingGatewayId,
                  displayLabel: label,
                  environment: spec.supportsSandbox ? env : 'live',
                  publicConfig,
                  isDefault,
                  ...(provider === 'payglocal'
                    ? {
                        ...(pgForm.merchantId.trim() && pgForm.keyId.trim()
                          ? { keyId: `${pgForm.merchantId.trim()}::${pgForm.keyId.trim()}` }
                          : {}),
                        ...(pgForm.privateKeyPem.trim() ? { keySecret: pgForm.privateKeyPem } : {}),
                        ...(pgForm.webhookSecret.trim() ? { webhookSecret: pgForm.webhookSecret } : {}),
                      }
                    : {
                        ...(keyId ? { keyId: keyId.trim() } : {}),
                        ...(keySecret ? { keySecret } : {}),
                        ...(webhookSecret ? { webhookSecret } : {}),
                      }),
                }
              : {
                  provider,
                  environment: spec.supportsSandbox ? env : 'live',
                  displayLabel: label,
                  keyId:
                    provider === 'bank_transfer'
                      ? bankAccountNumber.trim()
                      : provider === 'upi_qr'
                        ? upiVpa.trim()
                        : provider === 'payglocal'
                          ? `${pgForm.merchantId.trim()}::${pgForm.keyId.trim()}`
                          : keyId.trim(),
                  keySecret:
                    provider === 'bank_transfer'
                      ? bankIfsc.trim()
                      : provider === 'upi_qr'
                        ? upiPayee.trim()
                        : provider === 'payglocal'
                          ? pgForm.privateKeyPem
                          : keySecret,
                  webhookSecret: provider === 'payglocal' ? pgForm.webhookSecret : webhookSecret,
                  publicConfig,
                  isDefault,
                }
          ),
        });
        const body = await readApiJson<{
          error?: string;
          data?: { health_status?: string; last_error?: string | null };
          validation?: { valid: boolean; issues: string[]; warnings: string[] };
        }>(res, 'Could not save platform gateway');
        await load();
        return body;
      }
    );
    if (resData) {
      resetGatewayForm();
      const hs = resData.data?.health_status;
      if (hs === 'configuration_invalid') {
        setFeedback({
          tone: 'warn',
          text: `Gateway saved, but Configuration Invalid: ${resData.data?.last_error ?? resData.validation?.issues.join(' ') ?? 'Check credentials.'} Click "Test Gateway" after updating.`,
        });
      } else {
        const warnText = resData.validation?.warnings?.length ? ` Note: ${resData.validation.warnings.join(' ')}` : '';
        setFeedback({
          tone: 'ok',
          text: `Platform gateway "${spec.name}" saved.${hs === 'configured' ? ' Click "Test Gateway" to verify live API connectivity.' : ''}${warnText}`,
        });
      }
    }
  }

  async function testGateway(g: PlatformGatewayRow) {
    const out = await runAction(
      `gw:test:${g.id}`,
      `Testing live connectivity & credentials for ${g.display_label}...`,
      async () => {
        const res = await fetch('/api/admin/platform-gateways/test', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ id: g.id }),
        });
        const body = await readApiJson<{
          error?: string;
          result?: { ok: boolean; healthStatus: string; summary: string; details: string[]; latencyMs: number };
        }>(res, 'Gateway health check failed');
        await load();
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

  async function toggleGateway(g: PlatformGatewayRow, patch: { isActive?: boolean; isDefault?: boolean }) {
    await runAction(
      `gw:toggle:${g.id}`,
      patch.isDefault ? `Setting ${g.display_label} as default...` : `Updating ${g.display_label}...`,
      async () => {
        const res = await fetch('/api/admin/platform-gateways', {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ id: g.id, ...patch }),
        });
        await readApiJson(res, 'Could not update gateway');
        await load();
      },
      `Updated ${g.display_label}.`
    );
  }

  async function deleteGateway(id: string) {
    const ok = await runAction(
      `gw:delete:${id}`,
      'Removing platform gateway...',
      async () => {
        const res = await fetch(`/api/admin/platform-gateways?id=${encodeURIComponent(id)}`, { method: 'DELETE' });
        await readApiJson(res, 'Could not delete gateway');
        await load();
        return true;
      },
      'Platform gateway removed.'
    );
    if (ok) setConfirmDeleteId(null);
  }

  async function handleCreateInvoice(e: React.FormEvent) {
    e.preventDefault();
    const minor = toMinorUnits(invAmountMajor || '0', invCurrency, currencies);
    if (minor <= 0) { setFeedback({ tone: 'err', text: 'Amount must be greater than zero.' }); return; }
    const ok = await runAction(
      'inv:create',
      'Creating payment approval request & invoice...',
      async () => {
        const res = await fetch('/api/admin/platform-revenue', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            kind: 'platform_invoice',
            tenantId: invTenantId,
            provider: invProvider,
            purpose: invPurpose,
            planId: invPlanId || undefined,
            billingInterval: invInterval,
            isActivationPayment: invIsActivation,
            amountMinor: minor,
            currency: invCurrency.toUpperCase(),
            offlineReferenceNote: invNote || undefined,
          }),
        });
        await readApiJson(res, 'Could not create payment approval record');
        await load();
        return true;
      },
      'Payment approval / invoice record created.'
    );
    if (ok) { setInvAmountMajor(''); setInvNote(''); }
  }

  async function handleSaveRule(e: React.FormEvent) {
    e.preventDefault();
    const ok = await runAction(
      'rule:save',
      `Saving fee rule "${ruleName}"...`,
      async () => {
        const res = await fetch('/api/admin/platform-revenue', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            kind: 'fee_rule',
            code: ruleCode,
            name: ruleName,
            revenueStream: ruleStream,
            feeType: ruleType,
            feeValue: Number(ruleValue || '0'),
            currency: defaultCurrency,
            isActive: ruleActive,
            notes: ruleNotes,
          }),
        });
        await readApiJson(res, 'Could not save fee rule');
        await load();
        return true;
      },
      `Platform fee/commission rule "${ruleName}" saved.`
    );
    if (ok) { setRuleCode(''); setRuleName(''); setRuleValue('0'); setRuleNotes(''); }
  }

  async function confirmDeleteRuleAction() {
    if (!confirmDeleteRule) return;
    const rule = confirmDeleteRule;
    const ok = await runAction(
      `rule:delete:${rule.id}`,
      `Deleting fee rule "${rule.name}"...`,
      async () => {
        const res = await fetch(`/api/admin/platform-revenue?feeRuleId=${encodeURIComponent(rule.id)}`, { method: 'DELETE' });
        await readApiJson(res, 'Could not delete fee rule');
        await load();
        return true;
      },
      `Fee rule "${rule.name}" deleted.`
    );
    if (ok) setConfirmDeleteRule(null);
  }

  async function handleIntentAction(intentId: string, action: 'verify_offline' | 'reject_offline' | 'refund') {
    const reason = (actionNotes[intentId] ?? '').trim();
    if (reason.length < 3) {
      setFeedback({ tone: 'err', text: 'Enter a verification remark / rejection reason (min 3 characters).' });
      return;
    }
    const labelMap = {
      verify_offline: 'Approving payment and activating plan...',
      reject_offline: 'Rejecting payment and recording reason...',
      refund: 'Creating refund request...',
    };
    const ok = await runAction(
      `intent:${action}:${intentId}`,
      labelMap[action],
      async () => {
        const res = await fetch('/api/admin/platform-revenue', {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ intentId, action, reason }),
        });
        await readApiJson(res, 'Action failed');
        await load();
        return true;
      },
      `Payment action "${action}" completed and logged in audit trail.`
    );
    if (ok && viewIntent?.id === intentId) setViewIntent(null);
  }

  async function handleEditIntentSave(e: React.FormEvent) {
    e.preventDefault();
    if (!editIntent) return;
    const minor = editIntentAmount ? toMinorUnits(editIntentAmount, editIntent.currency, currencies) : undefined;
    const ok = await runAction(
      'intent:edit',
      'Saving payment record changes...',
      async () => {
        const res = await fetch('/api/admin/platform-revenue', {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            intentId: editIntent.id,
            action: 'edit',
            offlineReferenceNote: editIntentRef,
            rejectionReason: editIntentReason || undefined,
            amountMinor: minor && minor > 0 ? minor : undefined,
            status: editIntentStatus || undefined,
            reason: 'Updated by Super Admin',
          }),
        });
        await readApiJson(res, 'Could not update payment record');
        await load();
        return true;
      },
      'Payment record updated & logged in audit trail.'
    );
    if (ok) setEditIntent(null);
  }

  async function handleDeleteIntent() {
    if (!deleteIntentTarget) return;
    const target = deleteIntentTarget;
    const ok = await runAction(
      `intent:delete:${target.id}`,
      'Deleting payment verification record...',
      async () => {
        const res = await fetch(
          `/api/admin/platform-revenue?id=${encodeURIComponent(target.id)}&force=${forceDeletePaid ? 'true' : 'false'}`,
          { method: 'DELETE' }
        );
        await readApiJson(res, 'Could not delete payment record');
        await load();
        return true;
      },
      'Payment verification record deleted cleanly.'
    );
    if (ok) {
      setDeleteIntentTarget(null);
      setForceDeletePaid(false);
    }
  }

  const totalPages = Math.max(1, Math.ceil(intentsTotal / limit));

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 text-lg font-bold">
            <Landmark className="h-5 w-5 text-[#006B5C]" aria-hidden="true" />
            Platform Gateways &amp; Payment Approvals (Full CRUD)
          </h2>
          <p className="mt-0.5 text-xs text-muted-foreground">
            Manage BizVoxa payment gateways, bank details, UPI/QR settings, and review/edit/approve/reject/delete tenant payment submissions.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void load()}
          className="inline-flex items-center gap-1 rounded-lg border border-border bg-card px-3 py-1.5 text-xs font-medium hover:bg-muted"
        >
          <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
          Refresh
        </button>
      </div>

      <div className="flex items-start gap-2 rounded-xl border border-[#006B5C]/25 bg-[#E6F4EE]/70 p-3.5 text-xs text-[#00382E] dark:bg-[#009F88]/10 dark:text-[#A7F3D0]">
        <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-[#006B5C]" aria-hidden="true" />
        <p>
          <strong>Strict System A / System B isolation:</strong> Platform payment settings live exclusively in{' '}
          <code className="font-mono">platform_payment_provider_connections</code> with encrypted API secrets and independent webhooks.
        </p>
      </div>

      <AdminFeedbackBanner feedback={feedback} onDismiss={clearFeedback} />

      {/* KPI Strip */}
      <div className="grid gap-4 sm:grid-cols-4">
        <div className="rounded-xl border border-border bg-card p-4">
          <p className="text-xs font-medium text-muted-foreground">Verified Platform Revenue</p>
          {Object.keys(collectedByCurrency).length === 0 ? (
            <p className="mt-1 font-mono text-lg font-bold">{formatMinor(0, defaultCurrency)}</p>
          ) : (
            <div className="mt-1 space-y-0.5">
              {Object.entries(collectedByCurrency).map(([cur, amt]) => (
                <p key={cur} className="font-mono text-lg font-bold">{formatMinor(amt, cur)}</p>
              ))}
            </div>
          )}
        </div>
        <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-4">
          <p className="text-xs font-medium text-amber-950 dark:text-amber-200">Pending Approvals</p>
          <p className="mt-1 text-2xl font-extrabold text-amber-950 dark:text-amber-200">{pendingCount}</p>
          <p className="text-[11px] text-amber-900/80 dark:text-amber-300">Awaiting Super Admin review</p>
        </div>
        <div className="rounded-xl border border-border bg-card p-4">
          <p className="text-xs font-medium text-muted-foreground">Connected Gateways</p>
          <p className="mt-1 text-2xl font-extrabold">{gateways.length}</p>
          <p className="text-[11px] text-muted-foreground">{gateways.filter((g) => g.is_active).length} active</p>
        </div>
        <div className="rounded-xl border border-border bg-card p-4">
          <p className="text-xs font-medium text-muted-foreground">Invoices / Refunds</p>
          <p className="mt-1 text-2xl font-extrabold">{invoices.length}</p>
          <p className="text-[11px] text-muted-foreground">{refunds.length} refunds tracked</p>
        </div>
      </div>

      {/* Add / Edit Platform Gateway Form */}
      <form onSubmit={(e) => void handleSaveGateway(e)} className="grid gap-3 rounded-xl border border-border bg-card p-5 md:grid-cols-2 lg:grid-cols-3">
        <div className="md:col-span-2 lg:col-span-3 flex items-center justify-between">
          <h3 className="flex items-center gap-1.5 text-sm font-bold">
            {editingGatewayId ? <Pencil className="h-4 w-4 text-[#006B5C]" aria-hidden="true" /> : <Plus className="h-4 w-4 text-[#006B5C]" aria-hidden="true" />}
            {editingGatewayId ? `Edit Platform Gateway (${spec.name})` : 'Configure Platform Payment Gateway (9 Providers incl. PayGlocal, UPI/QR & Bank Transfer)'}
          </h3>
          {editingGatewayId && (
            <button type="button" onClick={resetGatewayForm} className="text-xs font-semibold text-muted-foreground hover:underline">
              Cancel edit
            </button>
          )}
        </div>
        <label className="text-xs font-medium">
          Provider
          <select
            value={provider}
            disabled={Boolean(editingGatewayId)}
            onChange={(e) => setProvider(e.target.value as PaymentProvider)}
            className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-xs disabled:opacity-60"
          >
            {ALL_PAYMENT_PROVIDERS.map((p) => (
              <option key={p} value={p}>{GATEWAY_REGISTRY[p].name}</option>
            ))}
          </select>
        </label>
        <label className="text-xs font-medium">
          Display Label
          <input
            required
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            placeholder={`e.g. BizVoxa ${spec.name}`}
            className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-xs"
          />
        </label>
        {spec.supportsSandbox ? (
          <label className="text-xs font-medium">
            Environment
            <select
              value={env}
              onChange={(e) => setEnv(e.target.value as 'sandbox' | 'live')}
              className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-xs"
            >
              <option value="sandbox">Sandbox / Test Mode</option>
              <option value="live">Live Mode</option>
            </select>
          </label>
        ) : (
          <div className="flex items-end text-xs text-muted-foreground">
            Offline method — human verification only
          </div>
        )}

        {provider === 'bank_transfer' ? (
          <>
            <label className="text-xs font-medium">
              Account Holder Name *
              <input required value={bankHolder} onChange={(e) => setBankHolder(e.target.value)} placeholder="e.g. BizVoxa Solutions" className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-xs" />
            </label>
            <label className="text-xs font-medium">
              Bank Name *
              <input required value={bankName} onChange={(e) => setBankName(e.target.value)} placeholder="e.g. IndusInd Bank" className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-xs" />
            </label>
            <label className="text-xs font-medium">
              Account Number *
              <input required value={bankAccountNumber} onChange={(e) => setBankAccountNumber(e.target.value)} placeholder="Full receiving account number" className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 font-mono text-xs" />
            </label>
            <label className="text-xs font-medium">
              IFSC / SWIFT Code *
              <input required value={bankIfsc} onChange={(e) => setBankIfsc(e.target.value.toUpperCase())} placeholder="e.g. INDB0000123" className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 font-mono text-xs" />
            </label>
            <label className="text-xs font-medium">
              Branch Name *
              <input required value={bankBranch} onChange={(e) => setBankBranch(e.target.value)} placeholder="e.g. Kalyan / Mumbai" className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-xs" />
            </label>
            <label className="text-xs font-medium">
              Optional UPI ID
              <input value={bankUpiId} onChange={(e) => setBankUpiId(e.target.value)} placeholder="e.g. bizvoxa@ybl" className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 font-mono text-xs" />
            </label>
          </>
        ) : provider === 'upi_qr' ? (
          <>
            <label className="text-xs font-medium">
              UPI ID / VPA *
              <input required value={upiVpa} onChange={(e) => setUpiVpa(e.target.value)} placeholder="e.g. bizvoxa@ybl" className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 font-mono text-xs" />
            </label>
            <label className="text-xs font-medium">
              Payee Name *
              <input required value={upiPayee} onChange={(e) => setUpiPayee(e.target.value)} placeholder="e.g. BizVoxa" className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-xs" />
            </label>
            <label className="text-xs font-medium">
              Optional Static QR Image (PNG/JPEG/WebP)
              <div className="mt-1 flex items-center gap-2">
                <input type="file" accept="image/png,image/jpeg,image/webp" onChange={(e) => void handleQrUpload(e)} className="text-xs" />
                {uploadingQr && <span className="text-[11px]">Uploading...</span>}
                {qrStoragePath && <span className="font-mono text-[11px] text-[#006B5C]">✓</span>}
              </div>
            </label>
          </>
        ) : provider === 'payglocal' ? (
          <PayGlocalConfigFields
            value={pgForm}
            onChange={setPgForm}
            environment={env}
            isEditing={Boolean(editingGatewayId)}
            webhookUrl={
              editingGatewayId
                ? (() => {
                    const row = gateways.find((g) => g.id === editingGatewayId);
                    return row?.webhook_url_hint && typeof window !== 'undefined'
                      ? `${window.location.origin}${row.webhook_url_hint}`
                      : null;
                  })()
                : null
            }
            onCopiedWebhook={() => setFeedback({ tone: 'ok', text: 'Copied PayGlocal webhook URL to clipboard.' })}
          />
        ) : (
          <>
            <label className="text-xs font-medium">
              {spec.credentialLabels.keyIdLabel}
              <input value={keyId} onChange={(e) => setKeyId(e.target.value)} autoComplete="off" placeholder="Encrypted at rest" className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 font-mono text-xs" />
            </label>
            <label className="text-xs font-medium">
              {spec.credentialLabels.keySecretLabel}
              <input type="password" value={keySecret} onChange={(e) => setKeySecret(e.target.value)} autoComplete="new-password" placeholder="Encrypted at rest" className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 font-mono text-xs" />
            </label>
            <label className="text-xs font-medium">
              {spec.credentialLabels.webhookSecretLabel}
              <input type="password" value={webhookSecret} onChange={(e) => setWebhookSecret(e.target.value)} autoComplete="new-password" placeholder="Optional until webhook attached" className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 font-mono text-xs" />
            </label>
          </>
        )}

        {spec.isOffline && (
          <label className="md:col-span-2 lg:col-span-3 text-xs font-medium">
            Public Customer Instructions (never include secrets)
            <input
              value={bankInstructions}
              onChange={(e) => setBankInstructions(e.target.value)}
              placeholder="e.g. Transfer exact payable amount and submit your 12-digit UTR & screenshot for verification."
              className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-xs"
            />
          </label>
        )}

        <div className="md:col-span-2 lg:col-span-3 flex flex-wrap items-center justify-between gap-2">
          <label className="inline-flex items-center gap-1.5 text-xs">
            <input type="checkbox" checked={isDefault} onChange={(e) => setIsDefault(e.target.checked)} />
            Set as default platform gateway
          </label>
          <button type="submit" className="rounded-md bg-[#006B5C] px-4 py-2 text-xs font-semibold text-white hover:bg-[#00584B]">
            {editingGatewayId ? 'Save Gateway Changes' : 'Save Platform Gateway'}
          </button>
        </div>
      </form>

      {/* Connected Platform Gateways Table */}
      <div className="overflow-x-auto rounded-xl border border-border bg-card" tabIndex={0} aria-label="Platform gateways table">
        <table className="w-full min-w-[700px] text-left text-xs">
          <thead className="border-b border-border bg-muted/40 uppercase text-muted-foreground">
            <tr>
              <th className="px-4 py-2.5">Gateway</th>
              <th className="px-4 py-2.5">Configured Details</th>
              <th className="px-4 py-2.5">Webhook URL</th>
              <th className="px-4 py-2.5">Status</th>
              <th className="px-4 py-2.5">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border/60">
            {gateways.length === 0 ? (
              <tr><td colSpan={5} className="px-4 py-4 text-muted-foreground">No platform payment gateways configured yet.</td></tr>
            ) : (
              gateways.map((g) => (
                <tr key={g.id}>
                  <td className="px-4 py-2.5">
                    <p className="font-semibold text-foreground">{g.display_label}</p>
                    <p className="font-mono text-[11px] text-muted-foreground">
                      {GATEWAY_REGISTRY[g.provider]?.name ?? g.provider} {g.is_default ? '· Default' : ''}
                    </p>
                  </td>
                  <td className="px-4 py-2.5 text-[11px] text-muted-foreground">
                    {g.provider === 'payglocal' && (
                      <div className="space-y-0.5 font-mono">
                        {typeof g.public_config?.merchantId === 'string' && g.public_config.merchantId && (
                          <p>MID: {g.public_config.merchantId}</p>
                        )}
                        {typeof g.public_config?.keyId === 'string' && g.public_config.keyId && (
                          <p>KID: {g.public_config.keyId}</p>
                        )}
                        <p className="font-sans text-[10px]">
                          {g.public_config?.encryptionMode === 'jwe_and_jws' ? 'JWE + JWS' : 'JWS only'}
                          {' · '}
                          {g.public_config?.webhookPublicKeyPem ? 'Webhook JWS key set' : g.diagnostics_json?.webhookConfigured ? 'Webhook HMAC set' : 'No webhook key'}
                        </p>
                      </div>
                    )}
                    {typeof g.public_config?.vpa === 'string' && <p className="font-mono">VPA: {g.public_config.vpa}</p>}
                    {typeof g.public_config?.bankName === 'string' && <p>{g.public_config.bankName} · {String(g.public_config.ifscCode ?? '')}</p>}
                    {typeof g.public_config?.accountMasked === 'string' && <p className="font-mono">Acct: {g.public_config.accountMasked}</p>}
                    {g.provider !== 'payglocal' && !g.public_config?.vpa && !g.public_config?.bankName && !g.public_config?.accountMasked && <span>Encrypted credentials</span>}
                  </td>
                  <td className="px-4 py-2.5 font-mono text-[11px]">
                    {g.webhook_url_hint ? (
                      <button
                        type="button"
                        onClick={() => {
                          void navigator.clipboard?.writeText(`${window.location.origin}${g.webhook_url_hint}`);
                          setFeedback({ tone: 'ok', text: `Copied webhook URL for ${g.display_label}` });
                        }}
                        className="inline-flex items-center gap-1 rounded border border-border px-2 py-1 hover:bg-muted"
                      >
                        <Copy className="h-3 w-3" aria-hidden="true" />
                        Copy URL
                      </button>
                    ) : (
                      <span className="text-muted-foreground">Manual verify</span>
                    )}
                  </td>
                  <td className="px-4 py-2.5 space-y-1">
                    <div className="flex flex-wrap items-center gap-1">
                      <StatusPill status={g.is_active ? 'active' : 'disabled'} />
                      <HealthBadge status={g.health_status} />
                      <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] uppercase">{g.environment}</span>
                    </div>
                    {g.last_error && (
                      <p className="max-w-[260px] text-[10px] leading-snug text-[#BA1A1A]" title={g.last_error}>
                        {g.last_error}
                      </p>
                    )}
                    {g.last_tested_at && (
                      <p className="text-[10px] text-muted-foreground">Tested: {formatDateTime(g.last_tested_at)}</p>
                    )}
                  </td>
                  <td className="px-4 py-2.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void testGateway(g)}
                        className="inline-flex items-center gap-1 rounded border border-[#006B5C]/40 bg-[#E6F4EE]/60 px-2 py-1 font-semibold text-[#00473D] hover:bg-[#D4EBE2] disabled:opacity-60"
                      >
                        {busyKey === `gw:test:${g.id}` ? <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" /> : <Stethoscope className="h-3 w-3" aria-hidden="true" />}
                        {busyKey === `gw:test:${g.id}` ? 'Testing...' : 'Test'}
                      </button>
                      <button type="button" onClick={() => startEditGateway(g)} className="inline-flex items-center gap-1 rounded border border-border px-2 py-1 hover:bg-muted">
                        <Pencil className="h-3 w-3" aria-hidden="true" />Edit
                      </button>
                      <button type="button" onClick={() => void toggleGateway(g, { isActive: !g.is_active })} className="rounded border border-border px-2 py-1 hover:bg-muted">
                        {g.is_active ? 'Disable' : 'Enable'}
                      </button>
                      {!g.is_default && (
                        <button type="button" onClick={() => void toggleGateway(g, { isDefault: true })} className="rounded border border-border px-2 py-1 hover:bg-muted">
                          Default
                        </button>
                      )}
                      {confirmDeleteId === g.id ? (
                        <span className="inline-flex items-center gap-1">
                          <button type="button" onClick={() => void deleteGateway(g.id)} className="rounded bg-[#BA1A1A] px-2 py-1 text-white">Confirm</button>
                          <button type="button" onClick={() => setConfirmDeleteId(null)} className="rounded border border-border px-2 py-1">Cancel</button>
                        </span>
                      ) : (
                        <button type="button" onClick={() => setConfirmDeleteId(g.id)} aria-label={`Delete ${g.display_label}`} className="rounded border border-border p-1 text-[#BA1A1A] hover:bg-muted">
                          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {/* Collapsible Step-by-Step PayGlocal GCC Setup & Troubleshooting Guide */}
      <PayGlocalSetupGuide />

      {/* Payment Verification & Approvals Management (Full CRUD, Search, Filter, Sort, Pagination) */}
      <section className="space-y-4 rounded-xl border border-border bg-card p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-base font-bold text-foreground">
              Payment Verification &amp; Admin Approvals ({intentsTotal})
            </h3>
            <p className="text-xs text-muted-foreground">
              Review submitted proofs, verify UTRs, approve/reject with reasons, edit, create manual approval records, or delete with safeguards.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="pointer-events-none absolute top-2 left-2.5 h-3.5 w-3.5 text-muted-foreground" />
              <input
                value={q}
                onChange={(e) => { setQ(e.target.value); setPage(1); }}
                placeholder="Search company, UTR, ref..."
                className="rounded-md border border-border bg-background py-1.5 pr-3 pl-8 text-xs"
              />
            </div>
            <select aria-label="Filter payment status" value={statusFilter} onChange={(e) => { setStatusFilter(e.target.value); setPage(1); }} className="rounded-md border border-border bg-background px-2.5 py-1.5 text-xs">
              <option value="all">All statuses</option>
              <option value="offline_awaiting_verification">Pending Review</option>
              <option value="offline_verified">Approved (Manual)</option>
              <option value="paid">Paid (Gateway)</option>
              <option value="failed">Rejected / Failed</option>
              <option value="created">Initiated</option>
              <option value="refund_pending">Refund Pending</option>
            </select>
            <select aria-label="Filter payment provider" value={providerFilter} onChange={(e) => { setProviderFilter(e.target.value); setPage(1); }} className="rounded-md border border-border bg-background px-2.5 py-1.5 text-xs">
              <option value="all">All providers</option>
              {ALL_PAYMENT_PROVIDERS.map((p) => <option key={p} value={p}>{p}</option>)}
            </select>
            <select aria-label="Sort payments" value={sort} onChange={(e) => setSort(e.target.value as typeof sort)} className="rounded-md border border-border bg-background px-2.5 py-1.5 text-xs">
              <option value="newest">Newest first</option>
              <option value="oldest">Oldest first</option>
              <option value="amount_desc">Amount high→low</option>
              <option value="amount_asc">Amount low→high</option>
            </select>
          </div>
        </div>

        <div className="overflow-x-auto rounded-lg border border-border" tabIndex={0} aria-label="Payment approvals table">
          <table className="w-full min-w-[920px] text-left text-xs">
            <thead className="border-b border-border bg-muted/40 uppercase text-muted-foreground">
              <tr>
                <th className="px-3 py-2.5">Company / Owner</th>
                <th className="px-3 py-2.5">Ref / Plan / Cycle</th>
                <th className="px-3 py-2.5">Method / UTR / Proof</th>
                <th className="px-3 py-2.5">Amount</th>
                <th className="px-3 py-2.5">Status</th>
                <th className="px-3 py-2.5">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border/60">
              {intents.length === 0 ? (
                <tr><td colSpan={6} className="px-4 py-6 text-center text-muted-foreground">No payment records match the current filters.</td></tr>
              ) : (
                intents.map((i) => (
                  <tr key={i.id}>
                    <td className="px-3 py-2.5">
                      <p className="font-semibold text-foreground">{i.tenantName}</p>
                      <p className="text-[11px] text-muted-foreground">{i.ownerEmail || i.tenantSlug}</p>
                      <p className="text-[10px] text-muted-foreground">{formatDateTime(i.created_at)}</p>
                    </td>
                    <td className="px-3 py-2.5">
                      <p className="font-mono font-semibold">{i.submissionRef ?? i.id.slice(0, 8)}</p>
                      <p className="text-[11px] text-muted-foreground">{i.planName ?? i.purpose} · {i.billing_interval ?? 'monthly'}{i.is_activation_payment ? ' · ACTIVATION' : ''}</p>
                    </td>
                    <td className="px-3 py-2.5">
                      <p className="font-mono">{i.provider}</p>
                      {i.offline_reference_note && <p className="max-w-[200px] truncate text-[11px] text-muted-foreground" title={i.offline_reference_note}>UTR: {i.offline_reference_note}</p>}
                      {i.proofSignedUrl && (
                        <a href={i.proofSignedUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 font-semibold text-[#006B5C] hover:underline">
                          Proof <ExternalLink className="h-3 w-3" aria-hidden="true" />
                        </a>
                      )}
                    </td>
                    <td className="px-3 py-2.5 font-mono font-semibold">{formatMinor(Number(i.amount_minor), i.currency)}</td>
                    <td className="px-3 py-2.5">
                      <StatusPill status={i.status} />
                      {i.rejection_reason && <p className="mt-0.5 max-w-[160px] truncate text-[10px] text-[#BA1A1A]" title={i.rejection_reason}>{i.rejection_reason}</p>}
                    </td>
                    <td className="px-3 py-2.5">
                      <div className="flex flex-wrap items-center gap-1">
                        <input
                          value={actionNotes[i.id] ?? ''}
                          onChange={(e) => setActionNotes((prev) => ({ ...prev, [i.id]: e.target.value }))}
                          placeholder="Remark / reason"
                          className="w-28 rounded border border-border bg-background px-2 py-1 text-[11px]"
                        />
                        {i.status === 'offline_awaiting_verification' && (
                          <>
                            <button type="button" onClick={() => void handleIntentAction(i.id, 'verify_offline')} className="inline-flex items-center gap-1 rounded bg-[#006B5C] px-2 py-1 text-[11px] font-semibold text-white">
                              <CheckCircle2 className="h-3 w-3" aria-hidden="true" />Approve
                            </button>
                            <button type="button" onClick={() => void handleIntentAction(i.id, 'reject_offline')} className="inline-flex items-center gap-1 rounded border border-border px-2 py-1 text-[11px] text-[#BA1A1A]">
                              <XCircle className="h-3 w-3" aria-hidden="true" />Reject
                            </button>
                          </>
                        )}
                        {['paid', 'offline_verified'].includes(i.status) && (
                          <>
                            <button type="button" onClick={() => void handleIntentAction(i.id, 'refund')} className="inline-flex items-center gap-1 rounded border border-border px-2 py-1 text-[11px] hover:bg-muted">
                              <Undo2 className="h-3 w-3" aria-hidden="true" />Refund
                            </button>
                            <a href={`/api/payments/receipt/${i.id}`} target="_blank" rel="noopener noreferrer" aria-label={`Receipt for ${i.submissionRef ?? i.id}`} className="rounded border border-border p-1 text-[#006B5C] hover:bg-muted">
                              <FileDown className="h-3.5 w-3.5" aria-hidden="true" />
                            </a>
                          </>
                        )}
                        <button type="button" aria-label={`Inspect ${i.submissionRef ?? i.id}`} onClick={() => setViewIntent(i)} className="rounded border border-border p-1 hover:bg-muted">
                          <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          aria-label={`Edit ${i.submissionRef ?? i.id}`}
                          onClick={() => {
                            setEditIntent(i);
                            setEditIntentRef(i.offline_reference_note ?? '');
                            setEditIntentAmount((Number(i.amount_minor) / 100).toFixed(2));
                            setEditIntentStatus(i.status);
                            setEditIntentReason(i.rejection_reason ?? '');
                          }}
                          className="rounded border border-border p-1 hover:bg-muted"
                        >
                          <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                        <button type="button" aria-label={`Delete ${i.submissionRef ?? i.id}`} onClick={() => { setDeleteIntentTarget(i); setForceDeletePaid(false); }} className="rounded border border-border p-1 text-[#BA1A1A] hover:bg-muted">
                          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        <div className="flex items-center justify-between text-xs text-muted-foreground">
          <span>Page {page} of {totalPages} ({intentsTotal} total records)</span>
          <div className="flex gap-2">
            <button type="button" disabled={page <= 1} onClick={() => setPage((p) => p - 1)} className="rounded border border-border px-3 py-1 disabled:opacity-40">Previous</button>
            <button type="button" disabled={page >= totalPages} onClick={() => setPage((p) => p + 1)} className="rounded border border-border px-3 py-1 disabled:opacity-40">Next</button>
          </div>
        </div>
      </section>

      {/* Payment Detail + Proof Preview + Audit Trail Modal */}
      {viewIntent && (
        <div role="dialog" aria-modal="true" className="space-y-4 rounded-xl border border-[#006B5C]/40 bg-card p-6">
          <div className="flex items-start justify-between">
            <div>
              <h4 className="text-base font-bold text-foreground">Payment Submission Details: {viewIntent.submissionRef}</h4>
              <p className="text-xs text-muted-foreground">{viewIntent.tenantName} · {viewIntent.ownerEmail} · {formatDateTime(viewIntent.created_at)}</p>
            </div>
            <button type="button" onClick={() => setViewIntent(null)} aria-label="Close payment details" className="rounded p-1 hover:bg-muted"><X className="h-4 w-4" /></button>
          </div>
          <div className="grid gap-4 md:grid-cols-2">
            <dl className="space-y-1.5 text-xs">
              <div><dt className="inline text-muted-foreground">Plan / Cycle: </dt><dd className="inline font-semibold">{viewIntent.planName ?? '—'} · {viewIntent.billing_interval ?? 'monthly'}</dd></div>
              <div><dt className="inline text-muted-foreground">Amount: </dt><dd className="inline font-mono font-bold">{formatMinor(Number(viewIntent.amount_minor), viewIntent.currency)}</dd></div>
              <div><dt className="inline text-muted-foreground">Method: </dt><dd className="inline font-mono">{viewIntent.provider}</dd></div>
              <div><dt className="inline text-muted-foreground">UTR / Ref: </dt><dd className="inline font-mono">{viewIntent.offline_reference_note || '—'}</dd></div>
              <div><dt className="inline text-muted-foreground">Status: </dt><dd className="inline"><StatusPill status={viewIntent.status} /></dd></div>
              {viewIntent.verifiedByEmail && <div><dt className="inline text-muted-foreground">Verified By: </dt><dd className="inline font-mono">{viewIntent.verifiedByEmail} ({formatDateTime(viewIntent.verified_at)})</dd></div>}
              {viewIntent.rejection_reason && <div className="text-[#BA1A1A]"><dt className="inline font-semibold">Rejection Reason: </dt><dd className="inline">{viewIntent.rejection_reason}</dd></div>}
            </dl>
            <div>
              {viewIntent.proofSignedUrl ? (
                <a href={viewIntent.proofSignedUrl} target="_blank" rel="noopener noreferrer">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={viewIntent.proofSignedUrl} alt="Submitted payment proof screenshot" className="max-h-64 rounded-lg border border-border object-contain" />
                </a>
              ) : (
                <p className="rounded-lg bg-muted p-4 text-xs text-muted-foreground">No proof screenshot uploaded.</p>
              )}
            </div>
          </div>
          <div>
            <h5 className="text-xs font-bold uppercase text-muted-foreground">Audit Trail ({viewIntent.history?.length ?? 0})</h5>
            <ul className="mt-1 divide-y divide-border text-xs">
              {(viewIntent.history ?? []).map((h) => (
                <li key={h.id} className="flex items-center justify-between py-1.5">
                  <span className="font-mono">{h.action} — {h.actorEmail}</span>
                  <span className="text-muted-foreground">{formatDateTime(h.created_at)}</span>
                </li>
              ))}
              {(viewIntent.history ?? []).length === 0 && <li className="py-1 text-muted-foreground">No audit entries yet.</li>}
            </ul>
          </div>
        </div>
      )}

      {/* Edit Approval Record Modal */}
      {editIntent && (
        <form onSubmit={(e) => void handleEditIntentSave(e)} className="space-y-3 rounded-xl border border-[#006B5C]/40 bg-card p-5">
          <div className="flex items-center justify-between">
            <h4 className="text-sm font-bold">Edit Payment Record: {editIntent.submissionRef}</h4>
            <button type="button" onClick={() => setEditIntent(null)} aria-label="Close edit payment" className="rounded p-1 hover:bg-muted"><X className="h-4 w-4" /></button>
          </div>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <label className="text-xs font-medium">UTR / Reference
              <input value={editIntentRef} onChange={(e) => setEditIntentRef(e.target.value)} className="mt-1 w-full rounded border border-border bg-background px-2.5 py-1.5 font-mono text-xs" />
            </label>
            <label className="text-xs font-medium">Amount ({editIntent.currency})
              <input type="number" step="0.01" min={0.01} value={editIntentAmount} onChange={(e) => setEditIntentAmount(e.target.value)} className="mt-1 w-full rounded border border-border bg-background px-2.5 py-1.5 font-mono text-xs" />
            </label>
            <label className="text-xs font-medium">Status
              <select value={editIntentStatus} onChange={(e) => setEditIntentStatus(e.target.value)} className="mt-1 w-full rounded border border-border bg-background px-2.5 py-1.5 text-xs">
                {['created', 'offline_awaiting_verification', 'offline_verified', 'paid', 'failed', 'refund_pending'].map((s) => <option key={s} value={s}>{s}</option>)}
              </select>
            </label>
            <label className="text-xs font-medium">Rejection Reason / Remark
              <input value={editIntentReason} onChange={(e) => setEditIntentReason(e.target.value)} className="mt-1 w-full rounded border border-border bg-background px-2.5 py-1.5 text-xs" />
            </label>
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setEditIntent(null)} className="rounded border border-border px-3 py-1.5 text-xs">Cancel</button>
            <button type="submit" className="rounded bg-[#006B5C] px-4 py-1.5 text-xs font-semibold text-white">Save Record</button>
          </div>
        </form>
      )}

      {/* Delete Approval Record Dialog */}
      {deleteIntentTarget && (
        <div role="dialog" aria-modal="true" className="rounded-xl border border-[#BA1A1A]/40 bg-[#FFEDE9] p-5 text-[#5D1807]">
          <h4 className="text-sm font-bold">Confirm Delete Payment Record: {deleteIntentTarget.submissionRef}</h4>
          <p className="mt-1 text-xs">{deleteIntentTarget.tenantName} · {formatMinor(Number(deleteIntentTarget.amount_minor), deleteIntentTarget.currency)} ({deleteIntentTarget.status})</p>
          {['paid', 'offline_verified'].includes(deleteIntentTarget.status) && (
            <label className="mt-2 inline-flex items-center gap-1.5 text-xs font-semibold">
              <input type="checkbox" checked={forceDeletePaid} onChange={(e) => setForceDeletePaid(e.target.checked)} />
              Force delete verified/paid revenue record (audited)
            </label>
          )}
          <div className="mt-3 flex gap-2">
            <button type="button" onClick={() => void handleDeleteIntent()} className="rounded bg-[#BA1A1A] px-3 py-1.5 text-xs font-semibold text-white">Confirm Delete</button>
            <button type="button" onClick={() => setDeleteIntentTarget(null)} className="rounded border border-[#9A4430]/40 bg-white px-3 py-1.5 text-xs text-[#101828]">Cancel</button>
          </div>
        </div>
      )}

      {/* Fee Rules & Create Payment Approval / Invoice */}
      <div className="grid gap-6 lg:grid-cols-2">
        <form onSubmit={(e) => void handleSaveRule(e)} className="grid gap-2.5 rounded-xl border border-border bg-card p-5 sm:grid-cols-2">
          <h3 className="sm:col-span-2 text-sm font-bold">Platform Fee &amp; Commission Rules ({feeRules.length})</h3>
          <input required value={ruleCode} onChange={(e) => setRuleCode(e.target.value.toLowerCase())} placeholder="rule-code" className="rounded-md border border-border bg-background px-3 py-1.5 font-mono text-xs" />
          <input required value={ruleName} onChange={(e) => setRuleName(e.target.value)} placeholder="Display name" className="rounded-md border border-border bg-background px-3 py-1.5 text-xs" />
          <select aria-label="Fee rule revenue stream" value={ruleStream} onChange={(e) => setRuleStream(e.target.value as typeof ruleStream)} className="rounded-md border border-border bg-background px-3 py-1.5 text-xs">
            {['subscription', 'addon', 'setup_fee', 'commission', 'overage'].map((s) => <option key={s} value={s}>{s}</option>)}
          </select>
          <select aria-label="Fee rule calculation type" value={ruleType} onChange={(e) => setRuleType(e.target.value as typeof ruleType)} className="rounded-md border border-border bg-background px-3 py-1.5 text-xs">
            <option value="percent_bps">Percent (bps, 100 = 1%)</option>
            <option value="fixed_minor">Fixed (paise/cents)</option>
          </select>
          <input type="number" min={0} value={ruleValue} onChange={(e) => setRuleValue(e.target.value)} placeholder="Value (0 = placeholder)" className="rounded-md border border-border bg-background px-3 py-1.5 font-mono text-xs" />
          <label className="flex items-center gap-1.5 text-xs"><input type="checkbox" checked={ruleActive} onChange={(e) => setRuleActive(e.target.checked)} />Active rule</label>
          <input value={ruleNotes} onChange={(e) => setRuleNotes(e.target.value)} placeholder="Notes / approval reference" className="sm:col-span-2 rounded-md border border-border bg-background px-3 py-1.5 text-xs" />
          <button type="submit" disabled={isBusy} className="sm:col-span-2 inline-flex items-center justify-center gap-1.5 rounded-md bg-[#006B5C] px-4 py-2 text-xs font-semibold text-white disabled:opacity-60">
            {busyKey === 'rule:save' && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
            {busyKey === 'rule:save' ? 'Saving Fee Rule...' : 'Save Fee Rule'}
          </button>
          {confirmDeleteRule && (
            <div className="sm:col-span-2">
              <ConfirmActionBar
                title={`Delete Fee Rule: ${confirmDeleteRule.name}`}
                description={`Remove rule "${confirmDeleteRule.code}" from platform fee definitions.`}
                busy={busyKey === `rule:delete:${confirmDeleteRule.id}`}
                onConfirm={() => void confirmDeleteRuleAction()}
                onCancel={() => setConfirmDeleteRule(null)}
              />
            </div>
          )}
          <ul className="sm:col-span-2 mt-2 divide-y divide-border text-xs">
            {feeRules.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <div>
                  <p className="font-semibold">{r.name}</p>
                  <p className="font-mono text-[11px] text-muted-foreground">{r.code} · {r.revenue_stream} · {r.fee_type === 'percent_bps' ? `${(r.fee_value / 100).toFixed(2)}%` : `${r.currency} ${(r.fee_value / 100).toFixed(2)}`}</p>
                </div>
                <div className="flex items-center gap-1.5">
                  <StatusPill status={r.is_active ? 'active' : 'disabled'} />
                  <button
                    type="button"
                    disabled={isBusy}
                    aria-label={`Edit fee rule ${r.code}`}
                    onClick={() => {
                      setRuleCode(r.code);
                      setRuleName(r.name);
                      setRuleStream(r.revenue_stream as typeof ruleStream);
                      setRuleType(r.fee_type);
                      setRuleValue(String(r.fee_value));
                      setRuleActive(r.is_active);
                      setRuleNotes(r.notes ?? '');
                    }}
                    className="rounded border border-border p-1 hover:bg-muted"
                  >
                    <Pencil className="h-3 w-3" aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    disabled={isBusy}
                    aria-label={`Delete fee rule ${r.code}`}
                    onClick={() => setConfirmDeleteRule(r)}
                    className="rounded border border-border p-1 text-[#BA1A1A] hover:bg-muted"
                  >
                    <Trash2 className="h-3 w-3" aria-hidden="true" />
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </form>

        <form onSubmit={(e) => void handleCreateInvoice(e)} className="grid gap-2.5 rounded-xl border border-border bg-card p-5 sm:grid-cols-2">
          <h3 className="sm:col-span-2 text-sm font-bold">Create Payment Approval Request / Invoice</h3>
          <select aria-label="Target company for payment request" required value={invTenantId} onChange={(e) => setInvTenantId(e.target.value)} className="sm:col-span-2 rounded-md border border-border bg-background px-3 py-1.5 text-xs">
            <option value="">Select registered company...</option>
            {tenants.map((t) => <option key={t.id} value={t.id}>{t.name} ({t.slug})</option>)}
          </select>
          <select aria-label="Plan for payment request" value={invPlanId} onChange={(e) => setInvPlanId(e.target.value)} className="rounded-md border border-border bg-background px-3 py-1.5 text-xs">
            <option value="">Optional plan link...</option>
            {plans.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
          <select aria-label="Billing interval" value={invInterval} onChange={(e) => setInvInterval(e.target.value as 'monthly' | 'annual')} className="rounded-md border border-border bg-background px-3 py-1.5 text-xs">
            <option value="monthly">Monthly</option>
            <option value="annual">Annual</option>
          </select>
          <select aria-label="Platform invoice payment provider" value={invProvider} onChange={(e) => setInvProvider(e.target.value as PaymentProvider)} className="rounded-md border border-border bg-background px-3 py-1.5 text-xs">
            {ALL_PAYMENT_PROVIDERS.map((p) => <option key={p} value={p}>{GATEWAY_REGISTRY[p].name}</option>)}
          </select>
          <select aria-label="Platform invoice purpose" value={invPurpose} onChange={(e) => setInvPurpose(e.target.value as typeof invPurpose)} className="rounded-md border border-border bg-background px-3 py-1.5 text-xs">
            {['subscription', 'addon', 'setup_fee', 'commission', 'custom'].map((p) => <option key={p} value={p}>{p}</option>)}
          </select>
          <input required type="number" min={1} step="0.01" value={invAmountMajor} onChange={(e) => setInvAmountMajor(e.target.value)} placeholder="Amount (major units, e.g. 999)" className="rounded-md border border-border bg-background px-3 py-1.5 text-xs" />
          <CurrencySelector value={invCurrency} onChange={setInvCurrency} ariaLabel="Platform invoice currency" className="rounded-md border border-border bg-background px-3 py-1.5 font-mono text-xs" />
          <input value={invNote} onChange={(e) => setInvNote(e.target.value)} placeholder="UTR / invoice reference note" className="sm:col-span-2 rounded-md border border-border bg-background px-3 py-1.5 text-xs" />
          <label className="sm:col-span-2 inline-flex items-center gap-1.5 text-xs"><input type="checkbox" checked={invIsActivation} onChange={(e) => setInvIsActivation(e.target.checked)} />Mark as account activation payment</label>
          <button type="submit" className="sm:col-span-2 rounded-md bg-[#101828] px-4 py-2 text-xs font-semibold text-white">Create Approval Request &amp; Invoice</button>
        </form>
      </div>
    </div>
  );
}
