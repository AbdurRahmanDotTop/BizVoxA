'use client';

import { useCallback, useEffect, useState } from 'react';
import { CreditCard, FileText, RefreshCw, ShieldAlert } from 'lucide-react';
import { StatusBadge } from '@/components/bizvoxa/status-badge';

interface PaymentIntentRow {
  id: string;
  purpose_type: string;
  amount_minor: number;
  amount_paid_minor: number;
  currency: string;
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

export function PaymentsConsole() {
  const [intents, setIntents] = useState<PaymentIntentRow[]>([]);
  const [invoices, setInvoices] = useState<InvoiceRow[]>([]);
  const [feedback, setFeedback] = useState<string | null>(null);

  const [customerName, setCustomerName] = useState('');
  const [amountInr, setAmountInr] = useState('1000');
  const [provider, setProvider] = useState<'razorpay' | 'cashfree' | 'payu'>('razorpay');

  const [invCustomer, setInvCustomer] = useState('');
  const [invSubtotalInr, setInvSubtotalInr] = useState('1000');
  const [invTaxBps, setInvTaxBps] = useState('0');
  const [invSellerState, setInvSellerState] = useState('MH');
  const [invSupplyState, setInvSupplyState] = useState('MH');
  const [invIsGst, setInvIsGst] = useState(false);

  const loadAll = useCallback(async () => {
    setFeedback(null);
    try {
      const [pRes, iRes] = await Promise.all([
        fetch('/api/v1/payments/links'),
        fetch('/api/v1/invoices'),
      ]);
      if (pRes.ok) setIntents(((await pRes.json()) as { data?: PaymentIntentRow[] }).data ?? []);
      if (iRes.ok) setInvoices(((await iRes.json()) as { data?: InvoiceRow[] }).data ?? []);
      if (!pRes.ok && !iRes.ok) {
        setFeedback('Live payment/invoice tables are awaiting migration 081 on your connected Supabase project.');
      }
    } catch {
      setFeedback('Unable to reach payment API endpoints.');
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    async function init() {
      try {
        const [pRes, iRes] = await Promise.all([
          fetch('/api/v1/payments/links'),
          fetch('/api/v1/invoices'),
        ]);
        if (cancelled) return;
        if (pRes.ok) setIntents(((await pRes.json()) as { data?: PaymentIntentRow[] }).data ?? []);
        if (iRes.ok) setInvoices(((await iRes.json()) as { data?: InvoiceRow[] }).data ?? []);
        if (!pRes.ok && !iRes.ok) {
          setFeedback('Live payment/invoice tables are awaiting migration 081 on your connected Supabase project.');
        }
      } catch {
        if (!cancelled) setFeedback('Unable to reach payment API endpoints.');
      }
    }
    void init();
    return () => {
      cancelled = true;
    };
  }, []);

  async function handleCreateLink(e: React.FormEvent) {
    e.preventDefault();
    setFeedback(null);
    const res = await fetch('/api/v1/payments/links', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        purposeType: 'manual',
        amountMinor: Math.max(100, Math.round(Number(amountInr || '0') * 100)),
        currency: 'INR',
        provider,
        customerName,
        idempotencyKey: `ui-pay-${crypto.randomUUID()}`,
      }),
    });
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    if (!res.ok) {
      setFeedback(body.error ?? 'Could not create payment intent.');
      return;
    }
    setCustomerName('');
    setFeedback('Payment intent created. Connect merchant credentials for live gateway checkout URLs.');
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
        subtotalMinor: Math.max(0, Math.round(Number(invSubtotalInr || '0') * 100)),
        taxRateBps: Number(invTaxBps || '0'),
        sellerStateCode: invSellerState,
        placeOfSupplyStateCode: invSupplyState,
        isGstInvoice: invIsGst,
        currency: 'INR',
      }),
    });
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    if (!res.ok) {
      setFeedback(body.error ?? 'Could not issue invoice.');
      return;
    }
    setInvCustomer('');
    setFeedback('Sequential invoice issued.');
    await loadAll();
  }

  return (
    <div className="space-y-6 p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-2xl font-bold text-foreground">Payments, QR &amp; GST Invoices</h1>
            <StatusBadge status="beta" />
          </div>
          <p className="mt-1 text-sm text-muted-foreground">
            Tenant-owned Razorpay, Cashfree, and PayU adapters. Funds settle directly to your merchant account.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <span className="inline-flex items-center gap-1.5 rounded-full border border-[#9A4430]/30 bg-[#FFEDE9] px-3 py-1 text-xs font-semibold text-[#5D1807]">
            <ShieldAlert className="h-3.5 w-3.5" aria-hidden="true" />
            SANDBOX MODE (until live keys configured)
          </span>
          <button
            type="button"
            onClick={() => void loadAll()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-card px-3 py-1.5 text-xs font-medium text-foreground hover:bg-muted"
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            Refresh
          </button>
        </div>
      </div>

      {feedback && (
        <div role="status" className="rounded-lg border border-border bg-muted/60 px-4 py-2.5 text-sm text-foreground">
          {feedback}
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-2">
        <section className="rounded-xl border border-border bg-card p-5">
          <div className="flex items-center gap-2">
            <CreditCard className="h-4 w-4 text-[#006B5C]" aria-hidden="true" />
            <h2 className="text-base font-semibold text-foreground">Payment Intents &amp; Links ({intents.length})</h2>
          </div>
          <form onSubmit={(e) => void handleCreateLink(e)} className="mt-4 grid gap-3 sm:grid-cols-3">
            <label className="text-xs font-medium text-foreground sm:col-span-3">
              Customer name
              <input
                required
                minLength={2}
                value={customerName}
                onChange={(e) => setCustomerName(e.target.value)}
                placeholder="e.g. Priya Sharma"
                className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground"
              />
            </label>
            <label className="text-xs font-medium text-foreground">
              Amount (INR)
              <input
                type="number"
                min={1}
                value={amountInr}
                onChange={(e) => setAmountInr(e.target.value)}
                className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground"
              />
            </label>
            <label className="text-xs font-medium text-foreground">
              Gateway
              <select
                value={provider}
                onChange={(e) => setProvider(e.target.value as 'razorpay' | 'cashfree' | 'payu')}
                className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground"
              >
                <option value="razorpay">Razorpay</option>
                <option value="cashfree">Cashfree</option>
                <option value="payu">PayU</option>
              </select>
            </label>
            <div className="flex items-end">
              <button
                type="submit"
                className="w-full rounded-md bg-[#006B5C] px-4 py-2 text-sm font-semibold text-white hover:opacity-95"
              >
                Create intent
              </button>
            </div>
          </form>
          <ul className="mt-4 divide-y divide-border text-sm">
            {intents.length === 0 ? (
              <li className="py-3 text-muted-foreground">No payment intents recorded yet.</li>
            ) : (
              intents.map((p) => (
                <li key={p.id} className="flex items-center justify-between py-2.5">
                  <div>
                    <p className="font-mono text-xs text-foreground">{p.status}</p>
                    <p className="text-xs text-muted-foreground">{p.purpose_type}</p>
                  </div>
                  <span className="font-mono text-xs text-foreground">
                    {p.currency} {(p.amount_minor / 100).toFixed(2)}
                  </span>
                </li>
              ))
            )}
          </ul>
        </section>

        <section className="rounded-xl border border-border bg-card p-5">
          <div className="flex items-center gap-2">
            <FileText className="h-4 w-4 text-[#006B5C]" aria-hidden="true" />
            <h2 className="text-base font-semibold text-foreground">GST-Ready Invoices ({invoices.length})</h2>
          </div>
          <form onSubmit={(e) => void handleIssueInvoice(e)} className="mt-4 grid gap-3 sm:grid-cols-2">
            <label className="text-xs font-medium text-foreground sm:col-span-2">
              Customer / legal name
              <input
                required
                minLength={2}
                value={invCustomer}
                onChange={(e) => setInvCustomer(e.target.value)}
                placeholder="Customer or business name"
                className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground"
              />
            </label>
            <label className="text-xs font-medium text-foreground">
              Subtotal (INR)
              <input
                type="number"
                min={0}
                value={invSubtotalInr}
                onChange={(e) => setInvSubtotalInr(e.target.value)}
                className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground"
              />
            </label>
            <label className="text-xs font-medium text-foreground">
              Tax rate (bps, e.g. 1800 = 18%)
              <input
                type="number"
                min={0}
                max={5000}
                value={invTaxBps}
                onChange={(e) => setInvTaxBps(e.target.value)}
                className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground"
              />
            </label>
            <label className="text-xs font-medium text-foreground">
              Seller state code
              <input
                value={invSellerState}
                onChange={(e) => setInvSellerState(e.target.value.toUpperCase())}
                className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground"
              />
            </label>
            <label className="text-xs font-medium text-foreground">
              Place of supply state
              <input
                value={invSupplyState}
                onChange={(e) => setInvSupplyState(e.target.value.toUpperCase())}
                className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground"
              />
            </label>
            <label className="flex items-center gap-2 text-xs font-medium text-foreground">
              <input
                type="checkbox"
                checked={invIsGst}
                onChange={(e) => setInvIsGst(e.target.checked)}
              />
              Mark as GST tax invoice (CA-verified rate)
            </label>
            <button
              type="submit"
              className="rounded-md bg-[#006B5C] px-4 py-2 text-sm font-semibold text-white hover:opacity-95"
            >
              Issue invoice
            </button>
          </form>
          <ul className="mt-4 divide-y divide-border text-sm">
            {invoices.length === 0 ? (
              <li className="py-3 text-muted-foreground">No invoices issued yet.</li>
            ) : (
              invoices.map((inv) => (
                <li key={inv.id} className="flex items-center justify-between py-2.5">
                  <div>
                    <p className="font-mono text-xs font-semibold text-foreground">{inv.invoice_number}</p>
                    <p className="text-xs text-muted-foreground">{inv.customer_name}</p>
                  </div>
                  <span className="font-mono text-xs text-foreground">
                    {inv.currency} {(inv.total_minor / 100).toFixed(2)}
                  </span>
                </li>
              ))
            )}
          </ul>
        </section>
      </div>

      <section className="rounded-xl border border-border bg-card p-6 text-sm text-muted-foreground">
        <h2 className="text-base font-bold text-foreground">Webhook &amp; Offline Verification Policy</h2>
        <p className="mt-2">
          Online payments at{' '}
          <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs">/api/webhooks/payments/[provider]/[connectionId]</code>{' '}
          verify HMAC signatures against the exact raw request body before running server-side status, amount, currency, and reference reconciliation.
          Offline payments require authorized human approval via{' '}
          <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs">/api/v1/payments/offline-claims/[id]/verify</code>{' '}
          (zero automated screenshot approval).
        </p>
      </section>
    </div>
  );
}
