'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { Package, RefreshCw, ShoppingBag } from 'lucide-react';
import { StatusBadge } from '@/components/bizvoxa/status-badge';
import { useGlobalConfig } from '@/components/bizvoxa/global-config-provider';

interface ProductRow {
  id: string;
  name: string;
  fulfillment_mode: string;
  is_active: boolean;
}

interface OrderRow {
  id: string;
  status: string;
  subtotal_minor: number;
  total_minor: number;
  currency: string;
  created_at: string;
}

export function CommerceConsole() {
  const { formatMinor } = useGlobalConfig();
  const [products, setProducts] = useState<ProductRow[]>([]);
  const [orders, setOrders] = useState<OrderRow[]>([]);
  const [name, setName] = useState('');
  const [fulfillmentMode, setFulfillmentMode] = useState<'delivery' | 'pickup' | 'digital'>('delivery');
  const [feedback, setFeedback] = useState<string | null>(null);

  const loadAll = useCallback(async () => {
    setFeedback(null);
    try {
      const [pRes, oRes] = await Promise.all([
        fetch('/api/v1/products'),
        fetch('/api/v1/orders'),
      ]);
      if (pRes.ok) setProducts(((await pRes.json()) as { data?: ProductRow[] }).data ?? []);
      if (oRes.ok) setOrders(((await oRes.json()) as { data?: OrderRow[] }).data ?? []);
      if (!pRes.ok && !oRes.ok) {
        setFeedback('Live catalogue/orders tables are awaiting migration 082 on your connected Supabase project.');
      }
    } catch {
      setFeedback('Unable to reach commerce API endpoints.');
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    async function init() {
      try {
        const [pRes, oRes] = await Promise.all([
          fetch('/api/v1/products'),
          fetch('/api/v1/orders'),
        ]);
        if (cancelled) return;
        if (pRes.ok) setProducts(((await pRes.json()) as { data?: ProductRow[] }).data ?? []);
        if (oRes.ok) setOrders(((await oRes.json()) as { data?: OrderRow[] }).data ?? []);
        if (!pRes.ok && !oRes.ok) {
          setFeedback('Live catalogue/orders tables are awaiting migration 082 on your connected Supabase project.');
        }
      } catch {
        if (!cancelled) setFeedback('Unable to reach commerce API endpoints.');
      }
    }
    void init();
    return () => {
      cancelled = true;
    };
  }, []);

  async function handleCreateProduct(e: React.FormEvent) {
    e.preventDefault();
    setFeedback(null);
    const res = await fetch('/api/v1/products', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name, fulfillmentMode }),
    });
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    if (!res.ok) {
      setFeedback(body.error ?? 'Could not create product.');
      return;
    }
    setName('');
    setFeedback('Product created.');
    await loadAll();
  }

  return (
    <div className="space-y-6 p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-2xl font-bold text-foreground">Catalogue &amp; Orders</h1>
            <StatusBadge status="roadmap" />
          </div>
          <p className="mt-1 text-sm text-muted-foreground">
            Manage products, SKU variants, atomic inventory reservations, and server-recomputed WhatsApp orders.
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

      {feedback && (
        <div role="status" className="rounded-lg border border-border bg-muted/60 px-4 py-2.5 text-sm text-foreground">
          {feedback}
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-2">
        <section className="rounded-xl border border-border bg-card p-5">
          <div className="flex items-center gap-2">
            <Package className="h-4 w-4 text-[#006B5C]" aria-hidden="true" />
            <h2 className="text-base font-semibold text-foreground">Products ({products.length})</h2>
          </div>
          <form onSubmit={(e) => void handleCreateProduct(e)} className="mt-4 grid gap-3 sm:grid-cols-3">
            <label className="text-xs font-medium text-foreground sm:col-span-3">
              Product name
              <input
                required
                minLength={2}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Starter Consultation Kit"
                className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground"
              />
            </label>
            <label className="text-xs font-medium text-foreground sm:col-span-2">
              Fulfillment
              <select
                value={fulfillmentMode}
                onChange={(e) => setFulfillmentMode(e.target.value as 'delivery' | 'pickup' | 'digital')}
                className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground"
              >
                <option value="delivery">Delivery</option>
                <option value="pickup">Pickup</option>
                <option value="digital">Digital</option>
              </select>
            </label>
            <div className="flex items-end">
              <button
                type="submit"
                className="w-full rounded-md bg-[#006B5C] px-4 py-2 text-sm font-semibold text-white hover:opacity-95"
              >
                Add product
              </button>
            </div>
          </form>
          <ul className="mt-4 divide-y divide-border text-sm">
            {products.length === 0 ? (
              <li className="py-3 text-muted-foreground">No products in catalogue yet.</li>
            ) : (
              products.map((p) => (
                <li key={p.id} className="flex items-center justify-between py-2.5">
                  <span className="font-medium text-foreground">{p.name}</span>
                  <span className="font-mono text-xs text-muted-foreground">{p.fulfillment_mode}</span>
                </li>
              ))
            )}
          </ul>
        </section>

        <section className="rounded-xl border border-border bg-card p-5">
          <div className="flex items-center gap-2">
            <ShoppingBag className="h-4 w-4 text-[#006B5C]" aria-hidden="true" />
            <h2 className="text-base font-semibold text-foreground">Orders ({orders.length})</h2>
          </div>
          <p className="mt-2 text-xs text-muted-foreground">
            Totals are recomputed strictly from authoritative <code className="font-mono">product_variants</code> pricing on{' '}
            <code className="font-mono">POST /api/v1/orders</code> with immutable <code className="font-mono">order_items</code> snapshots.
          </p>
          <ul className="mt-4 divide-y divide-border text-sm">
            {orders.length === 0 ? (
              <li className="py-3 text-muted-foreground">No orders placed yet.</li>
            ) : (
              orders.map((o) => (
                <li key={o.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                  <span className="font-mono text-xs text-foreground">{o.status}</span>
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-xs text-foreground">
                      {formatMinor(o.total_minor, o.currency)}
                    </span>
                    {['draft', 'pending_payment'].includes(o.status) && o.total_minor > 0 && (
                      <Link
                        href={`/payments?tab=overview&purposeType=order&purposeId=${encodeURIComponent(o.id)}&amount=${encodeURIComponent((o.total_minor / 100).toFixed(2))}&currency=${encodeURIComponent(o.currency)}&name=${encodeURIComponent(`Order ${o.id.slice(0, 8).toUpperCase()}`)}`}
                        className="rounded border border-[#006B5C]/40 bg-[#E6F4EE]/60 px-2 py-0.5 text-[11px] font-semibold text-[#00473D] hover:bg-[#E6F4EE]"
                      >
                        Collect Payment
                      </Link>
                    )}
                  </div>
                </li>
              ))
            )}
          </ul>
        </section>
      </div>
    </div>
  );
}
