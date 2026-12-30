import { Package, ShoppingBag, RefreshCw } from 'lucide-react';
import { StatusBadge } from '@/components/bizvoxa/status-badge';

export default function CommerceDashboardPage() {
  return (
    <div className="space-y-6 p-6">
      <div>
        <div className="flex items-center gap-2">
          <h1 className="text-2xl font-bold text-foreground">Catalogue &amp; Orders</h1>
          <StatusBadge status="roadmap" />
        </div>
        <p className="mt-1 text-sm text-muted-foreground">
          Manage products, SKU variants, atomic inventory reservations, and server-recomputed WhatsApp orders.
        </p>
      </div>
      <div className="grid gap-4 md:grid-cols-3">
        {[
          { label: 'Products & SKUs', desc: 'Backed by /api/v1/products (unique SKU per tenant)', icon: Package },
          { label: 'Orders & Stock Holds', desc: 'Backed by /api/v1/orders (price-change guard)', icon: ShoppingBag },
          { label: 'Meta Commerce Sync', desc: 'Queued asynchronously via outbox_jobs', icon: RefreshCw },
        ].map((card) => (
          <div key={card.label} className="rounded-xl border border-border bg-card p-5">
            <card.icon className="h-4 w-4 text-[#008673]" aria-hidden="true" />
            <p className="mt-3 text-sm font-semibold text-foreground">{card.label}</p>
            <p className="mt-1 text-xs text-muted-foreground">{card.desc}</p>
          </div>
        ))}
      </div>
    </div>
  );
}
