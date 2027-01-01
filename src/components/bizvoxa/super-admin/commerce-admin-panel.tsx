'use client';

import { useCallback, useEffect, useState } from 'react';
import { RefreshCw, Trash2 } from 'lucide-react';
import { AdminFeedbackBanner, readApiJson, useAdminAction } from './admin-ui';
import { useGlobalConfig } from '@/components/bizvoxa/global-config-provider';

interface TenantRef { id: string; name: string; slug: string; status: string }
interface AdminProd {
  id: string;
  tenant_id: string;
  name: string;
  item_type: string;
  category: string;
  is_active: boolean;
  tenants?: { name?: string; slug?: string };
  product_variants?: Array<{ sku: string; price_minor: number; currency: string; stock_qty: number; track_inventory: boolean }>;
}
interface AdminOrd {
  id: string;
  tenant_id: string;
  order_number: string | null;
  channel: string;
  customer_name: string | null;
  payment_status: string;
  fulfillment_status: string;
  total_minor: number;
  amount_paid_minor: number;
  currency: string;
  tenants?: { name?: string; slug?: string };
}
interface AdminBk {
  id: string;
  tenant_id: string;
  status: string;
  customer_name: string;
  starts_at: string;
  price_minor: number;
  currency: string;
  booking_services?: { name?: string; booking_kind?: string };
  tenants?: { name?: string; slug?: string };
}

export function CommerceAdminPanel() {
  const { formatMinor } = useGlobalConfig();
  const [sub, setSub] = useState<'products' | 'orders' | 'bookings'>('products');
  const [tenantId, setTenantId] = useState('');
  const [tenants, setTenants] = useState<TenantRef[]>([]);
  const [products, setProducts] = useState<AdminProd[]>([]);
  const [orders, setOrders] = useState<AdminOrd[]>([]);
  const [bookings, setBookings] = useState<AdminBk[]>([]);
  const { busyKey, feedback, setFeedback, clearFeedback, runAction } = useAdminAction();

  const load = useCallback(async (tid = tenantId) => {
    const qs = tid ? `?tenantId=${encodeURIComponent(tid)}` : '';
    const res = await fetch(`/api/admin/commerce${qs}`, { cache: 'no-store' });
    const body = await readApiJson<{ error?: string; tenants: TenantRef[]; products: AdminProd[]; orders: AdminOrd[]; bookings: AdminBk[] }>(
      res,
      'Could not load cross-tenant commerce data'
    );
    setTenants(body.tenants ?? []);
    setProducts(body.products ?? []);
    setOrders(body.orders ?? []);
    setBookings(body.bookings ?? []);
  }, [tenantId]);

  useEffect(() => {
    let cancelled = false;
    async function init() {
      try {
        const qs = tenantId ? `?tenantId=${encodeURIComponent(tenantId)}` : '';
        const res = await fetch(`/api/admin/commerce${qs}`, { cache: 'no-store' });
        const body = await readApiJson<{ error?: string; tenants: TenantRef[]; products: AdminProd[]; orders: AdminOrd[]; bookings: AdminBk[] }>(
          res,
          'Could not load cross-tenant commerce data'
        );
        if (!cancelled) {
          setTenants(body.tenants ?? []);
          setProducts(body.products ?? []);
          setOrders(body.orders ?? []);
          setBookings(body.bookings ?? []);
        }
      } catch (e: unknown) {
        if (!cancelled) setFeedback({ tone: 'err', text: e instanceof Error ? e.message : 'Load failed' });
      }
    }
    void init();
    return () => { cancelled = true; };
  }, [tenantId, setFeedback]);

  async function patchEntity(payload: Record<string, unknown>, label: string) {
    await runAction('adm-com:patch', label, async () => {
      const res = await fetch('/api/admin/commerce', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      });
      await readApiJson(res, 'Update failed');
      await load(tenantId);
      return true;
    }, 'Updated successfully.');
  }

  async function deleteEntity(entity: 'product' | 'order' | 'booking', id: string, tid: string) {
    await runAction('adm-com:del', `Deleting ${entity}...`, async () => {
      const res = await fetch(`/api/admin/commerce?entity=${entity}&id=${encodeURIComponent(id)}&tenantId=${encodeURIComponent(tid)}`, { method: 'DELETE' });
      await readApiJson(res, 'Delete failed');
      await load(tenantId);
      return true;
    }, `${entity} deleted.`);
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-extrabold">Commerce, Orders &amp; Bookings (All Tenants)</h2>
          <p className="text-xs text-muted-foreground">Super Admin cross-tenant full CRUD control — every change is audited.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <select aria-label="Filter by tenant" value={tenantId} onChange={(e) => setTenantId(e.target.value)} className="rounded-lg border border-border bg-card px-3 py-1.5 text-xs">
            <option value="">All Companies</option>
            {tenants.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </select>
          <button type="button" onClick={() => void runAction('adm-com:ref', 'Refreshing...', () => load(tenantId), 'Refreshed.')} className="inline-flex items-center gap-1 rounded-lg border border-border bg-card px-3 py-1.5 text-xs font-medium hover:bg-muted">
            <RefreshCw className={`h-3.5 w-3.5 ${busyKey === 'adm-com:ref' ? 'animate-spin' : ''}`} /> Refresh
          </button>
        </div>
      </div>

      <AdminFeedbackBanner feedback={feedback} onDismiss={clearFeedback} />

      <div className="flex flex-wrap gap-2">
        {([
          ['products', `Products & Services (${products.length})`],
          ['orders', `Orders (${orders.length})`],
          ['bookings', `Bookings (${bookings.length})`],
        ] as const).map(([k, lbl]) => (
          <button key={k} type="button" onClick={() => setSub(k)} className={`rounded-lg px-3.5 py-2 text-xs font-semibold ${sub === k ? 'bg-[#006B5C] text-white' : 'border border-border bg-card hover:bg-muted'}`}>
            {lbl}
          </button>
        ))}
      </div>

      <div className="overflow-x-auto rounded-xl border border-border bg-card">
        {sub === 'products' && (
          <table className="min-w-full divide-y divide-border text-xs">
            <thead className="bg-muted/40 text-left text-[11px] uppercase text-muted-foreground">
              <tr><th className="px-4 py-2.5">Company</th><th className="px-3 py-2.5">Item</th><th className="px-3 py-2.5">Type</th><th className="px-3 py-2.5">Price</th><th className="px-3 py-2.5">Status</th><th className="px-4 py-2.5 text-right">Actions</th></tr>
            </thead>
            <tbody className="divide-y divide-border">
              {products.map((p) => (
                <tr key={p.id}>
                  <td className="px-4 py-2.5 font-medium">{p.tenants?.name ?? '—'}</td>
                  <td className="px-3 py-2.5 font-semibold">{p.name}</td>
                  <td className="px-3 py-2.5 capitalize">{p.item_type}</td>
                  <td className="px-3 py-2.5 font-mono">{p.product_variants?.[0] ? formatMinor(Number(p.product_variants[0].price_minor), p.product_variants[0].currency) : '—'}</td>
                  <td className="px-3 py-2.5">{p.is_active ? 'Active' : 'Hidden'}</td>
                  <td className="px-4 py-2.5 text-right">
                    <div className="inline-flex gap-1.5">
                      <button type="button" onClick={() => void patchEntity({ entity: 'product', id: p.id, tenantId: p.tenant_id, isActive: !p.is_active }, 'Toggling visibility...')} className="rounded border border-border px-2 py-1 hover:bg-muted">{p.is_active ? 'Hide' : 'Show'}</button>
                      <button type="button" onClick={() => void deleteEntity('product', p.id, p.tenant_id)} aria-label={`Delete ${p.name}`} className="rounded border border-red-300/60 px-2 py-1 text-red-700"><Trash2 className="h-3 w-3" /></button>
                    </div>
                  </td>
                </tr>
              ))}
              {products.length === 0 && <tr><td colSpan={6} className="px-4 py-8 text-center text-muted-foreground">No products or services found.</td></tr>}
            </tbody>
          </table>
        )}

        {sub === 'orders' && (
          <table className="min-w-full divide-y divide-border text-xs">
            <thead className="bg-muted/40 text-left text-[11px] uppercase text-muted-foreground">
              <tr><th className="px-4 py-2.5">Company</th><th className="px-3 py-2.5">Ref</th><th className="px-3 py-2.5">Customer</th><th className="px-3 py-2.5">Total</th><th className="px-3 py-2.5">Payment</th><th className="px-3 py-2.5">Fulfilment</th><th className="px-4 py-2.5 text-right">Actions</th></tr>
            </thead>
            <tbody className="divide-y divide-border">
              {orders.map((o) => (
                <tr key={o.id}>
                  <td className="px-4 py-2.5 font-medium">{o.tenants?.name ?? '—'}</td>
                  <td className="px-3 py-2.5 font-mono font-bold">{o.order_number || o.id.slice(0, 8).toUpperCase()}</td>
                  <td className="px-3 py-2.5">{o.customer_name || 'Guest'}</td>
                  <td className="px-3 py-2.5 font-mono">{formatMinor(Number(o.total_minor), o.currency)}</td>
                  <td className="px-3 py-2.5 uppercase">{o.payment_status}</td>
                  <td className="px-3 py-2.5">
                    <select aria-label="Order fulfillment status" value={o.fulfillment_status} onChange={(e) => void patchEntity({ entity: 'order', id: o.id, tenantId: o.tenant_id, fulfillmentStatus: e.target.value }, 'Updating order...')} className="rounded border border-border bg-background px-2 py-1 text-[11px]">
                      {['new', 'confirmed', 'packed', 'shipped', 'out_for_delivery', 'delivered', 'completed', 'cancelled'].map((st) => <option key={st} value={st}>{st}</option>)}
                    </select>
                  </td>
                  <td className="px-4 py-2.5 text-right">
                    <button type="button" onClick={() => void deleteEntity('order', o.id, o.tenant_id)} aria-label="Delete order" className="rounded border border-red-300/60 px-2 py-1 text-red-700"><Trash2 className="h-3 w-3" /></button>
                  </td>
                </tr>
              ))}
              {orders.length === 0 && <tr><td colSpan={7} className="px-4 py-8 text-center text-muted-foreground">No orders found.</td></tr>}
            </tbody>
          </table>
        )}

        {sub === 'bookings' && (
          <table className="min-w-full divide-y divide-border text-xs">
            <thead className="bg-muted/40 text-left text-[11px] uppercase text-muted-foreground">
              <tr><th className="px-4 py-2.5">Company</th><th className="px-3 py-2.5">Service</th><th className="px-3 py-2.5">Customer</th><th className="px-3 py-2.5">Date</th><th className="px-3 py-2.5">Amount</th><th className="px-3 py-2.5">Status</th><th className="px-4 py-2.5 text-right">Actions</th></tr>
            </thead>
            <tbody className="divide-y divide-border">
              {bookings.map((b) => (
                <tr key={b.id}>
                  <td className="px-4 py-2.5 font-medium">{b.tenants?.name ?? '—'}</td>
                  <td className="px-3 py-2.5">{b.booking_services?.name ?? '—'}</td>
                  <td className="px-3 py-2.5">{b.customer_name}</td>
                  <td className="px-3 py-2.5 font-mono">{new Date(b.starts_at).toLocaleDateString('en-IN')}</td>
                  <td className="px-3 py-2.5 font-mono">{formatMinor(Number(b.price_minor), b.currency)}</td>
                  <td className="px-3 py-2.5">
                    <select aria-label="Booking status" value={b.status} onChange={(e) => void patchEntity({ entity: 'booking', id: b.id, tenantId: b.tenant_id, bookingStatus: e.target.value }, 'Updating booking...')} className="rounded border border-border bg-background px-2 py-1 text-[11px]">
                      {['hold', 'pending_payment', 'confirmed', 'checked_in', 'completed', 'cancelled'].map((st) => <option key={st} value={st}>{st}</option>)}
                    </select>
                  </td>
                  <td className="px-4 py-2.5 text-right">
                    <button type="button" onClick={() => void deleteEntity('booking', b.id, b.tenant_id)} aria-label="Delete booking" className="rounded border border-red-300/60 px-2 py-1 text-red-700"><Trash2 className="h-3 w-3" /></button>
                  </td>
                </tr>
              ))}
              {bookings.length === 0 && <tr><td colSpan={7} className="px-4 py-8 text-center text-muted-foreground">No bookings found.</td></tr>}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
