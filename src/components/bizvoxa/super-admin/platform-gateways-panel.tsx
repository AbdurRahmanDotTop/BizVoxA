'use client';

import { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  Copy,
  Landmark,
  Plus,
  RefreshCw,
  ShieldCheck,
  Trash2,
  Undo2,
  XCircle,
} from 'lucide-react';
import { GATEWAY_REGISTRY, ALL_PAYMENT_PROVIDERS } from '@/lib/payments/registry';
import type { PaymentProvider } from '@/lib/payments/adapter';
import { useGlobalConfig } from '@/components/bizvoxa/global-config-provider';
import { CurrencySelector } from '@/components/bizvoxa/currency-selector';
import { toMinorUnits } from '@/lib/currency/global';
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
  created_at: string;
}

interface PlatformIntentRow {
  id: string;
  tenantName: string;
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

export function PlatformGatewaysPanel() {
  const { currencies, defaultCurrency, formatMinor } = useGlobalConfig();
  const [gateways, setGateways] = useState<PlatformGatewayRow[]>([]);
  const [tenants, setTenants] = useState<TenantRow[]>([]);
  const [collectedByCurrency, setCollectedByCurrency] = useState<Record<string, number>>({});
  const [intents, setIntents] = useState<PlatformIntentRow[]>([]);
  const [invoices, setInvoices] = useState<PlatformInvoiceRow[]>([]);
  const [refunds, setRefunds] = useState<PlatformRefundRow[]>([]);
  const [feeRules, setFeeRules] = useState<FeeRuleRow[]>([]);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  // Add gateway form state
  const [provider, setProvider] = useState<PaymentProvider>('razorpay');
  const [env, setEnv] = useState<'sandbox' | 'live'>('sandbox');
  const [label, setLabel] = useState('');
  const [keyId, setKeyId] = useState('');
  const [keySecret, setKeySecret] = useState('');
  const [webhookSecret, setWebhookSecret] = useState('');
  const [bankInstructions, setBankInstructions] = useState('');
  const [qrStoragePath, setQrStoragePath] = useState('');
  const [uploadingQr, setUploadingQr] = useState(false);
  const [isDefault, setIsDefault] = useState(false);

  // Create platform invoice/charge state
  const [invTenantId, setInvTenantId] = useState('');
  const [invProvider, setInvProvider] = useState<PaymentProvider>('razorpay');
  const [invPurpose, setInvPurpose] = useState<'subscription' | 'addon' | 'setup_fee' | 'commission' | 'custom'>('subscription');
  const [invAmountInr, setInvAmountInr] = useState('');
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
    const [gRes, rRes, tRes] = await Promise.all([
      fetch('/api/admin/platform-gateways', { cache: 'no-store' }),
      fetch('/api/admin/platform-revenue', { cache: 'no-store' }),
      fetch('/api/admin/tenants', { cache: 'no-store' }),
    ]);
    if (gRes.ok) {
      const b = (await gRes.json()) as { data?: PlatformGatewayRow[] };
      setGateways(b.data ?? []);
    }
    if (rRes.ok) {
      const b = (await rRes.json()) as {
        collectedByCurrency?: Record<string, number>;
        intents?: PlatformIntentRow[];
        invoices?: PlatformInvoiceRow[];
        refunds?: PlatformRefundRow[];
        feeRules?: FeeRuleRow[];
      };
      setCollectedByCurrency(b.collectedByCurrency ?? {});
      setIntents(b.intents ?? []);
      setInvoices(b.invoices ?? []);
      setRefunds(b.refunds ?? []);
      setFeeRules(b.feeRules ?? []);
    }
    if (tRes.ok) {
      setTenants(((await tRes.json()) as { data?: TenantRow[] }).data ?? []);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    async function init() {
      const [gRes, rRes, tRes] = await Promise.all([
        fetch('/api/admin/platform-gateways', { cache: 'no-store' }),
        fetch('/api/admin/platform-revenue', { cache: 'no-store' }),
        fetch('/api/admin/tenants', { cache: 'no-store' }),
      ]);
      if (cancelled) return;
      if (gRes.ok) setGateways(((await gRes.json()) as { data?: PlatformGatewayRow[] }).data ?? []);
      if (rRes.ok) {
        const b = (await rRes.json()) as {
          collectedByCurrency?: Record<string, number>;
          intents?: PlatformIntentRow[];
          invoices?: PlatformInvoiceRow[];
          refunds?: PlatformRefundRow[];
          feeRules?: FeeRuleRow[];
        };
        setCollectedByCurrency(b.collectedByCurrency ?? {});
        setIntents(b.intents ?? []);
        setInvoices(b.invoices ?? []);
        setRefunds(b.refunds ?? []);
        setFeeRules(b.feeRules ?? []);
      }
      if (tRes.ok) setTenants(((await tRes.json()) as { data?: TenantRow[] }).data ?? []);
    }
    void init();
    return () => { cancelled = true; };
  }, []);

  const spec = GATEWAY_REGISTRY[provider];

  async function handleQrUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploadingQr(true);
    setFeedback(null);
    const fd = new FormData();
    fd.append('purpose', 'platform_qr');
    fd.append('file', file);
    const res = await fetch('/api/payments/media', { method: 'POST', body: fd });
    const body = (await res.json().catch(() => ({}))) as { error?: string; path?: string };
    setUploadingQr(false);
    if (!res.ok || !body.path) { setFeedback(body.error ?? 'QR upload failed.'); return; }
    setQrStoragePath(body.path);
    setFeedback('UPI QR image uploaded securely (PNG/JPEG/WebP verified).');
  }

  async function handleSaveGateway(e: React.FormEvent) {
    e.preventDefault();
    setFeedback(null);
    const publicConfig: Record<string, unknown> = {};
    if (provider === 'upi_qr') {
      publicConfig.vpa = keyId.trim();
      publicConfig.payeeName = keySecret.trim() || 'BizVoxa';
      if (qrStoragePath) publicConfig.qrStoragePath = qrStoragePath;
      if (bankInstructions) publicConfig.instructions = bankInstructions;
    } else if (spec.isOffline && bankInstructions) {
      publicConfig.instructions = bankInstructions;
    }
    const res = await fetch('/api/admin/platform-gateways', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        provider,
        environment: spec.supportsSandbox ? env : 'live',
        displayLabel: label,
        keyId,
        keySecret,
        webhookSecret,
        publicConfig,
        isDefault,
      }),
    });
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    if (!res.ok) {
      setFeedback(body.error ?? 'Could not save platform gateway.');
      return;
    }
    setLabel(''); setKeyId(''); setKeySecret(''); setWebhookSecret(''); setBankInstructions(''); setQrStoragePath(''); setIsDefault(false);
    setFeedback(`Platform gateway "${spec.name}" saved with AES-256-GCM encryption.`);
    await load();
  }

  async function toggleGateway(g: PlatformGatewayRow, patch: { isActive?: boolean; isDefault?: boolean }) {
    setFeedback(null);
    const res = await fetch('/api/admin/platform-gateways', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: g.id, ...patch }),
    });
    if (res.ok) {
      setFeedback(`Updated ${g.display_label}.`);
      await load();
    }
  }

  async function deleteGateway(id: string) {
    const res = await fetch(`/api/admin/platform-gateways?id=${encodeURIComponent(id)}`, { method: 'DELETE' });
    setConfirmDeleteId(null);
    if (res.ok) { setFeedback('Platform gateway removed.'); await load(); }
  }

  async function handleCreateInvoice(e: React.FormEvent) {
    e.preventDefault();
    setFeedback(null);
    const minor = toMinorUnits(invAmountInr || '0', invCurrency, currencies);
    if (minor <= 0) { setFeedback('Amount must be greater than zero.'); return; }
    const res = await fetch('/api/admin/platform-revenue', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        kind: 'platform_invoice',
        tenantId: invTenantId,
        provider: invProvider,
        purpose: invPurpose,
        amountMinor: minor,
        currency: invCurrency.toUpperCase(),
        offlineReferenceNote: invNote || undefined,
      }),
    });
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    if (!res.ok) { setFeedback(body.error ?? 'Could not create platform invoice.'); return; }
    setInvAmountInr(''); setInvNote('');
    setFeedback('Platform invoice and payment intent recorded.');
    await load();
  }

  async function handleSaveRule(e: React.FormEvent) {
    e.preventDefault();
    setFeedback(null);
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
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    if (!res.ok) { setFeedback(body.error ?? 'Could not save fee rule.'); return; }
    setRuleCode(''); setRuleName(''); setRuleValue('0'); setRuleNotes('');
    setFeedback('Platform fee/commission rule saved.');
    await load();
  }

  async function handleIntentAction(intentId: string, action: 'verify_offline' | 'reject_offline' | 'refund') {
    const reason = (actionNotes[intentId] ?? '').trim();
    if (reason.length < 3) {
      setFeedback('Enter a verification/refund reference note (min 3 characters).');
      return;
    }
    const res = await fetch('/api/admin/platform-revenue', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ intentId, action, reason }),
    });
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    if (!res.ok) { setFeedback(body.error ?? 'Action failed.'); return; }
    setFeedback(`Platform payment action "${action}" logged and saved.`);
    await load();
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 text-lg font-bold">
            <Landmark className="h-5 w-5 text-[#006B5C]" aria-hidden="true" />
            Platform Gateways &amp; Revenue (System A — Independent SaaS Billing)
          </h2>
          <p className="mt-0.5 text-xs text-muted-foreground">
            Collects BizVoxa subscriptions, add-ons, setup fees, and commissions independently from tenant customer accounts.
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
          <strong>Strict System A / System B isolation:</strong> Credentials saved here live exclusively in{' '}
          <code className="font-mono">platform_payment_provider_connections</code> with AES-256-GCM encryption and independent webhooks at{' '}
          <code className="font-mono">/api/webhooks/platform-payments/[provider]/[connectionId]</code>. Tenants can never view or reuse platform credentials.
        </p>
      </div>

      {feedback && (
        <div role="status" className="rounded-lg border border-border bg-muted/60 px-4 py-2 text-sm">
          {feedback}
        </div>
      )}

      {/* Revenue Totals */}
      <div className="grid gap-4 sm:grid-cols-3">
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
        <div className="rounded-xl border border-border bg-card p-4">
          <p className="text-xs font-medium text-muted-foreground">Connected Platform Gateways</p>
          <p className="mt-1 text-2xl font-extrabold">{gateways.length}</p>
          <p className="text-[11px] text-muted-foreground">{gateways.filter((g) => g.is_active).length} active across 7 supported options</p>
        </div>
        <div className="rounded-xl border border-border bg-card p-4">
          <p className="text-xs font-medium text-muted-foreground">Platform Invoices / Refunds</p>
          <p className="mt-1 text-2xl font-extrabold">{invoices.length}</p>
          <p className="text-[11px] text-muted-foreground">{refunds.length} refund records tracked</p>
        </div>
      </div>

      {/* Add Platform Gateway (All 7 Options) */}
      <form onSubmit={(e) => void handleSaveGateway(e)} className="grid gap-3 rounded-xl border border-border bg-card p-5 md:grid-cols-2 lg:grid-cols-3">
        <h3 className="md:col-span-2 lg:col-span-3 flex items-center gap-1.5 text-sm font-bold">
          <Plus className="h-4 w-4 text-[#006B5C]" aria-hidden="true" />
          Configure Platform Payment Gateway (All 9 Supported Providers incl. PayGlocal &amp; UPI/QR)
        </h3>
        <label className="text-xs font-medium">
          Provider
          <select
            value={provider}
            onChange={(e) => setProvider(e.target.value as PaymentProvider)}
            className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-xs"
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
            placeholder={`e.g. BizVoxa ${spec.name} ${spec.supportsSandbox ? env : 'Main'}`}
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

        <p className="md:col-span-2 lg:col-span-3 rounded-lg bg-muted/50 px-3 py-2 text-[11px] text-muted-foreground">
          <strong>Eligibility &amp; Webhook:</strong> {spec.eligibilityNote} ({spec.webhookScheme})
        </p>

        <label className="text-xs font-medium">
          {spec.credentialLabels.keyIdLabel}
          <input
            value={keyId}
            onChange={(e) => setKeyId(e.target.value)}
            autoComplete="off"
            placeholder="Encrypted at rest"
            className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 font-mono text-xs"
          />
        </label>
        <label className="text-xs font-medium">
          {spec.credentialLabels.keySecretLabel}
          <input
            type="password"
            value={keySecret}
            onChange={(e) => setKeySecret(e.target.value)}
            autoComplete="new-password"
            placeholder="Encrypted at rest (never returned)"
            className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 font-mono text-xs"
          />
        </label>
        <label className="text-xs font-medium">
          {spec.credentialLabels.webhookSecretLabel}
          <input
            type="password"
            value={webhookSecret}
            onChange={(e) => setWebhookSecret(e.target.value)}
            autoComplete="new-password"
            placeholder="Optional until live webhook attached"
            className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 font-mono text-xs"
          />
        </label>

        {provider === 'upi_qr' && (
          <label className="md:col-span-2 lg:col-span-3 text-xs font-medium">
            Upload Platform UPI QR Code Image (PNG/JPEG/WebP, max 5 MB — no SVG)
            <div className="mt-1 flex items-center gap-3">
              <input type="file" accept="image/png,image/jpeg,image/webp" onChange={(e) => void handleQrUpload(e)} className="text-xs" />
              {uploadingQr && <span className="text-xs text-muted-foreground">Uploading...</span>}
              {qrStoragePath && <span className="font-mono text-xs text-[#006B5C]">QR uploaded ✓</span>}
            </div>
          </label>
        )}

        {spec.isOffline && (
          <label className="md:col-span-2 lg:col-span-3 text-xs font-medium">
            Public Customer Instructions (never include secrets)
            <input
              value={bankInstructions}
              onChange={(e) => setBankInstructions(e.target.value)}
              placeholder="e.g. Share UTR/NEFT reference number after transfer for BizVoxa finance verification."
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
            Save Encrypted Platform Gateway
          </button>
        </div>
      </form>

      {/* Connected Platform Gateways List */}
      <div className="overflow-x-auto rounded-xl border border-border bg-card" tabIndex={0} aria-label="Platform gateways table">
        <table className="w-full min-w-[700px] text-left text-xs">
          <thead className="border-b border-border bg-muted/40 uppercase text-muted-foreground">
            <tr>
              <th className="px-4 py-2.5">Gateway</th>
              <th className="px-4 py-2.5">Mode</th>
              <th className="px-4 py-2.5">Independent Webhook URL</th>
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
                    {typeof g.public_config?.accountMasked === 'string' && (
                      <p className="font-mono text-[11px] text-muted-foreground">Acct: {g.public_config.accountMasked}</p>
                    )}
                  </td>
                  <td className="px-4 py-2.5 font-mono uppercase">{g.environment}</td>
                  <td className="px-4 py-2.5 font-mono text-[11px]">
                    {g.webhook_url_hint ? (
                      <button
                        type="button"
                        onClick={() => {
                          void navigator.clipboard?.writeText(`${window.location.origin}${g.webhook_url_hint}`);
                          setFeedback(`Copied webhook URL for ${g.display_label}`);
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
                  <td className="px-4 py-2.5"><StatusPill status={g.is_active ? 'active' : 'disabled'} /></td>
                  <td className="px-4 py-2.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => void toggleGateway(g, { isActive: !g.is_active })}
                        className="rounded border border-border px-2 py-1 hover:bg-muted"
                      >
                        {g.is_active ? 'Disable' : 'Enable'}
                      </button>
                      {!g.is_default && (
                        <button
                          type="button"
                          onClick={() => void toggleGateway(g, { isDefault: true })}
                          className="rounded border border-border px-2 py-1 hover:bg-muted"
                        >
                          Make default
                        </button>
                      )}
                      {confirmDeleteId === g.id ? (
                        <span className="inline-flex items-center gap-1">
                          <button type="button" onClick={() => void deleteGateway(g.id)} className="rounded bg-[#BA1A1A] px-2 py-1 text-white">Confirm</button>
                          <button type="button" onClick={() => setConfirmDeleteId(null)} className="rounded border border-border px-2 py-1">Cancel</button>
                        </span>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(g.id)}
                          aria-label={`Delete ${g.display_label}`}
                          className="rounded border border-border p-1 text-[#BA1A1A] hover:bg-muted"
                        >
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

      {/* Fee Rules & Create Platform Invoice */}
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
          <label className="flex items-center gap-1.5 text-xs">
            <input type="checkbox" checked={ruleActive} onChange={(e) => setRuleActive(e.target.checked)} />
            Active rule
          </label>
          <input value={ruleNotes} onChange={(e) => setRuleNotes(e.target.value)} placeholder="Notes / owner approval reference" className="sm:col-span-2 rounded-md border border-border bg-background px-3 py-1.5 text-xs" />
          <button type="submit" className="sm:col-span-2 rounded-md bg-[#006B5C] px-4 py-2 text-xs font-semibold text-white">Save Fee Rule</button>
          <ul className="sm:col-span-2 mt-2 divide-y divide-border text-xs">
            {feeRules.map((r) => (
              <li key={r.id} className="flex items-center justify-between py-2">
                <div>
                  <p className="font-semibold">{r.name}</p>
                  <p className="font-mono text-[11px] text-muted-foreground">{r.code} · {r.revenue_stream} · {r.fee_type === 'percent_bps' ? `${(r.fee_value / 100).toFixed(2)}%` : `${r.currency} ${(r.fee_value / 100).toFixed(2)}`}</p>
                </div>
                <StatusPill status={r.is_active ? 'active' : 'disabled'} />
              </li>
            ))}
          </ul>
        </form>

        <form onSubmit={(e) => void handleCreateInvoice(e)} className="grid gap-2.5 rounded-xl border border-border bg-card p-5 sm:grid-cols-2">
          <h3 className="sm:col-span-2 text-sm font-bold">Issue Platform Invoice / Tenant Charge</h3>
          <select aria-label="Target company for platform invoice" required value={invTenantId} onChange={(e) => setInvTenantId(e.target.value)} className="sm:col-span-2 rounded-md border border-border bg-background px-3 py-1.5 text-xs">
            <option value="">Select registered company...</option>
            {tenants.map((t) => <option key={t.id} value={t.id}>{t.name} ({t.slug})</option>)}
          </select>
          <select aria-label="Platform invoice payment provider" value={invProvider} onChange={(e) => setInvProvider(e.target.value as PaymentProvider)} className="rounded-md border border-border bg-background px-3 py-1.5 text-xs">
            {ALL_PAYMENT_PROVIDERS.map((p) => <option key={p} value={p}>{GATEWAY_REGISTRY[p].name}</option>)}
          </select>
          <select aria-label="Platform invoice purpose" value={invPurpose} onChange={(e) => setInvPurpose(e.target.value as typeof invPurpose)} className="rounded-md border border-border bg-background px-3 py-1.5 text-xs">
            {['subscription', 'addon', 'setup_fee', 'commission', 'custom'].map((p) => <option key={p} value={p}>{p}</option>)}
          </select>
          <input required type="number" min={1} step="0.01" value={invAmountInr} onChange={(e) => setInvAmountInr(e.target.value)} placeholder="Amount (major units, e.g. 999)" className="rounded-md border border-border bg-background px-3 py-1.5 text-xs" />
          <CurrencySelector value={invCurrency} onChange={setInvCurrency} ariaLabel="Platform invoice currency" className="rounded-md border border-border bg-background px-3 py-1.5 font-mono text-xs" />
          <input value={invNote} onChange={(e) => setInvNote(e.target.value)} placeholder="Optional UTR / invoice note" className="sm:col-span-2 rounded-md border border-border bg-background px-3 py-1.5 text-xs" />
          <button type="submit" className="sm:col-span-2 rounded-md bg-[#101828] px-4 py-2 text-xs font-semibold text-white">Create Platform Invoice &amp; Intent</button>
          <ul className="sm:col-span-2 mt-2 divide-y divide-border text-xs">
            {invoices.slice(0, 6).map((inv) => (
              <li key={inv.id} className="flex items-center justify-between py-2">
                <div>
                  <p className="font-mono font-semibold">{inv.invoice_number}</p>
                  <p className="text-[11px] text-muted-foreground">{inv.tenantName} · {formatDateTime(inv.issued_at)}</p>
                </div>
                <div className="flex items-center gap-2">
                  <span className="font-mono">{inv.currency} {(inv.total_minor / 100).toFixed(2)}</span>
                  <StatusPill status={inv.status} />
                </div>
              </li>
            ))}
          </ul>
        </form>
      </div>

      {/* Platform Payment Intents / Offline Verification / Refunds */}
      <div className="overflow-x-auto rounded-xl border border-border bg-card" tabIndex={0} aria-label="Platform payment intents table">
        <div className="border-b border-border px-4 py-3">
          <h3 className="text-sm font-bold">Platform Payment Intents, Offline Verification &amp; Refunds ({intents.length})</h3>
        </div>
        <table className="w-full min-w-[780px] text-left text-xs">
          <thead className="border-b border-border bg-muted/40 uppercase text-muted-foreground">
            <tr>
              <th className="px-4 py-2">Company</th>
              <th className="px-4 py-2">Provider / Purpose</th>
              <th className="px-4 py-2">Amount</th>
              <th className="px-4 py-2">Status</th>
              <th className="px-4 py-2">Human Verification / Refund Action</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border/60">
            {intents.length === 0 ? (
              <tr><td colSpan={5} className="px-4 py-4 text-muted-foreground">No platform payment intents created yet.</td></tr>
            ) : (
              intents.map((i) => (
                <tr key={i.id}>
                  <td className="px-4 py-2.5">
                    <p className="font-semibold">{i.tenantName}</p>
                    <p className="text-[11px] text-muted-foreground">{formatDateTime(i.created_at)}</p>
                  </td>
      <td className="px-4 py-2.5"><p className="font-mono">{i.provider} · {i.purpose}{i.is_activation_payment ? ' · ACTIVATION' : ''}</p>
                    {i.offline_reference_note && <p className="text-[11px] text-muted-foreground">Ref: {i.offline_reference_note}</p>}
                    {i.payment_proof_path && (
                      <button
                        type="button"
                        onClick={async () => {
                          const r = await fetch(`/api/payments/media?path=${encodeURIComponent(i.payment_proof_path!)}`);
                          if (r.ok) {
                            const { signedUrl } = (await r.json()) as { signedUrl: string };
                            window.open(signedUrl, '_blank', 'noopener,noreferrer');
                          }
                        }}
                        className="mt-0.5 text-[11px] font-semibold text-[#006B5C] underline"
                      >
                        View proof screenshot
                      </button>
                    )}
                  </td>
                  <td className="px-4 py-2.5 font-mono">{i.currency} {(i.amount_minor / 100).toFixed(2)}</td>
                  <td className="px-4 py-2.5"><StatusPill status={i.status} /></td>
                  <td className="px-4 py-2.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <input
                        value={actionNotes[i.id] ?? ''}
                        onChange={(e) => setActionNotes((prev) => ({ ...prev, [i.id]: e.target.value }))}
                        placeholder="UTR / reason note"
                        className="w-36 rounded border border-border bg-background px-2 py-1 text-[11px]"
                      />
                      {i.status === 'offline_awaiting_verification' && (
                        <>
                          <button type="button" onClick={() => void handleIntentAction(i.id, 'verify_offline')} className="inline-flex items-center gap-1 rounded bg-[#006B5C] px-2 py-1 text-[11px] font-semibold text-white">
                            <CheckCircle2 className="h-3 w-3" aria-hidden="true" />Verify
                          </button>
                          <button type="button" onClick={() => void handleIntentAction(i.id, 'reject_offline')} className="inline-flex items-center gap-1 rounded border border-border px-2 py-1 text-[11px] text-[#BA1A1A]">
                            <XCircle className="h-3 w-3" aria-hidden="true" />Reject
                          </button>
                        </>
                      )}
                      {['paid', 'offline_verified'].includes(i.status) && (
                        <button type="button" onClick={() => void handleIntentAction(i.id, 'refund')} className="inline-flex items-center gap-1 rounded border border-border px-2 py-1 text-[11px] hover:bg-muted">
                          <Undo2 className="h-3 w-3" aria-hidden="true" />Refund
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
    </div>
  );
}
