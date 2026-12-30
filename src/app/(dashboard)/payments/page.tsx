import { CreditCard, FileText, QrCode, ShieldAlert, ShieldCheck } from 'lucide-react';
import { StatusBadge } from '@/components/bizvoxa/status-badge';

export default function PaymentsDashboardPage() {
  return (
    <div className="space-y-6 p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-2xl font-bold text-foreground">Payments, QR &amp; GST Invoices</h1>
            <StatusBadge status="beta" />
          </div>
          <p className="mt-1 text-sm text-muted-foreground">
            Tenant-owned Razorpay, Cashfree, and PayU connections. Funds settle directly to your merchant account.
          </p>
        </div>
        <span className="inline-flex items-center gap-1.5 rounded-full border border-[#9A4430]/30 bg-[#FFEDE9] px-3 py-1 text-xs font-semibold text-[#5D1807]">
          <ShieldAlert className="h-3.5 w-3.5" aria-hidden="true" />
          SANDBOX MODE (until live keys configured)
        </span>
      </div>

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {[
          { label: 'Connected Gateways', desc: 'Razorpay / Cashfree / PayU (AES-256-GCM)', icon: CreditCard },
          { label: 'Dynamic QR + Link', desc: 'POST /api/v1/payments/links', icon: QrCode },
          { label: 'Offline Verification', desc: 'Human-only approval (zero OCR auto-pay)', icon: ShieldCheck },
          { label: 'GST-Ready Invoices', desc: 'Sequential FY numbering & credit notes', icon: FileText },
        ].map((card) => (
          <div key={card.label} className="rounded-xl border border-border bg-card p-5">
            <card.icon className="h-4 w-4 text-[#008673]" aria-hidden="true" />
            <p className="mt-3 text-sm font-semibold text-foreground">{card.label}</p>
            <p className="mt-1 text-xs text-muted-foreground">{card.desc}</p>
          </div>
        ))}
      </div>

      <section className="rounded-xl border border-border bg-card p-6 text-sm text-muted-foreground">
        <h2 className="text-base font-bold text-foreground">Webhook Verification Policy</h2>
        <p className="mt-2">
          Incoming payment webhooks at{' '}
          <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs">/api/webhooks/payments/[provider]/[connectionId]</code>{' '}
          verify HMAC signatures against the exact raw request body before running server-side status, amount, currency, and reference reconciliation.
        </p>
      </section>
    </div>
  );
}
