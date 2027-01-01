'use client';

import { useCallback, useEffect, useState } from 'react';
import { Pencil, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { AdminFeedbackBanner, AdminModal, readApiJson, useAdminAction } from './admin-ui';
import { useGlobalConfig } from '@/components/bizvoxa/global-config-provider';
import { toMinorUnits } from '@/lib/currency/global';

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
  customer_phone_e164?: string | null;
  customer_email?: string | null;
  tracking_code?: string | null;
  notes?: string | null;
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
  service_id: string;
  status: string;
  customer_name: string;
  customer_phone_e164: string;
  customer_email?: string | null;
  notes?: string | null;
  starts_at: string;
  price_minor: number;
  currency: string;
  booking_services?: { name?: string; booking_kind?: string };
  tenants?: { name?: string; slug?: string };
}
interface AdminSvc { id: string; tenant_id: string; name: string; booking_kind: string; duration_minutes: number }

export function CommerceAdminPanel() {
  const { currencies, defaultCurrency, formatMinor } = useGlobalConfig();
  const [sub, setSub] = useState<'products' | 'orders' | 'bookings'>('products');
  const [tenantId, setTenantId] = useState('');
  const [tenants, setTenants] = useState<TenantRef[]>([]);
  const [products, setProducts] = useState<AdminProd[]>([]);
  const [orders, setOrders] = useState<AdminOrd[]>([]);
  const [bookings, setBookings] = useState<AdminBk[]>([]);
  const [bookingServices, setBookingServices] = useState<AdminSvc[]>([]);
  const { busyKey, feedback, setFeedback, clearFeedback, runAction } = useAdminAction();

  // Create modal
  const [createOpen, setCreateOpen] = useState(false);
  const [cTenant, setCTenant] = useState('');
  const [cName, setCName] = useState('');
  const [cType, setCType] = useState<'physical' | 'digital' | 'service'>('physical');
  const [cPrice, setCPrice] = useState('499');
  const [cSku, setCSku] = useState('');
  const [cCustName, setCCustName] = useState('');
  const [cCustPhone, setCCustPhone] = useState('');
  const [cCustEmail, setCCustEmail] = useState('');
  const [cServiceId, setCServiceId] = useState('');
  const [cStartLocal, setCStartLocal] = useState('');

  // Edit modal
  const [editItem, setEditItem] = useState<{ entity: 'product' | 'order' | 'booking'; id: string; tenantId: string; title: string; name: string; category: string; phone: string; email: string; trackingCode: string; notes: string } | null>(null);

  const load = useCallback(async (tid = tenantId) => {
    const qs = tid ? `?tenantId=${encodeURIComponent(tid)}` : '';
    const res = await fetch(`/api/admin/commerce${qs}`, { cache: 'no-store' });
    const body = await readApiJson<{ error?: string; tenants: TenantRef[]; products: AdminProd[]; orders: AdminOrd[]; bookings: AdminBk[]; bookingServices: AdminSvc[] }>(
      res,
      'Could not load cross-tenant commerce data'
    );
    setTenants(body.tenants ?? []);
    setProducts(body.products ?? []);
    setOrders(body.orders ?? []);
    setBookings(body.bookings ?? []);
    setBookingServices(body.bookingServices ?? []);
  }, [tenantId]);

  useEffect(() => {
    let cancelled = false;
    async function init() {
      try {
        const qs = tenantId ? `?tenantId=${encodeURIComponent(tenantId)}` : '';
        const res = await fetch(`/api/admin/commerce${qs}`, { cache: 'no-store' });
        const body = await readApiJson<{ error?: string; tenants: TenantRef[]; products: AdminProd[]; orders: AdminOrd[]; bookings: AdminBk[]; bookingServices: AdminSvc[] }>(
          res,
          'Could not load cross-tenant commerce data'
        );
        if (!cancelled) {
          setTenants(body.tenants ?? []);
          setProducts(body.products ?? []);
          setOrders(body.orders ?? []);
          setBookings(body.bookings ?? []);
          setBookingServices(body.bookingServices ?? []);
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

  async function handleCreateSubmit(e: React.FormEvent) {
    e.preventDefault();
    const entity = sub === 'products' ? 'product' : sub === 'orders' ? 'order' : 'booking';
    const payload: Record<string, unknown> = { entity, tenantId: cTenant || tenantId || tenants[0]?.id };
    if (entity === 'product') {
      payload.name = cName;
      payload.itemType = cType;
      payload.priceMinor = toMinorUnits(cPrice || '0', defaultCurrency || 'INR', currencies);
      payload.currency = defaultCurrency || 'INR';
      payload.sku = cSku || undefined;
    } else if (entity === 'order') {
      payload.sku = cSku;
      payload.customerName = cCustName;
      payload.customerPhone = cCustPhone || undefined;
      payload.customerEmail = cCustEmail || undefined;
      payload.quantity = 1;
    } else {
      payload.serviceId = cServiceId;
      payload.customerName = cCustName;
      payload.customerPhone = cCustPhone;
      payload.customerEmail = cCustEmail || undefined;
      payload.startsAtIso = cStartLocal ? new Date(cStartLocal).toISOString() : new Date(Date.now() + 86_400_000).toISOString();
    }
    const ok = await runAction('adm-com:create', `Creating ${entity}...`, async () => {
      const res = await fetch('/api/admin/commerce', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      });
      await readApiJson(res, `Could not create ${entity}`);
      await load(tenantId);
      return true;
    }, `${entity} created.`);
    if (ok) { setCreateOpen(false); setCName(''); setCSku(''); setCCustName(''); setCCustPhone(''); setCCustEmail(''); }
  }

  const tenantSvcs = bookingServices.filter((s) => s.tenant_id === (cTenant || tenantId || tenants[0]?.id));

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
          <button
            type="button"
            onClick={() => {
              setCTenant(tenantId || tenants[0]?.id || '');
              setCreateOpen(true);
            }}
            className="inline-flex items-center gap-1 rounded-lg bg-[#006B5C] px-3 py-1.5 text-xs font-semibold text-white"
          >
            <Plus className="h-3.5 w-3.5" /> Create {sub === 'products' ? 'Item' : sub === 'orders' ? 'Order' : 'Booking'}
          </button>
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
                      <button type="button" aria-label={`Edit ${p.name}`} onClick={() => setEditItem({ entity: 'product', id: p.id, tenantId: p.tenant_id, title: p.name, name: p.name, category: p.category || '', phone: '', email: '', trackingCode: '', notes: '' })} className="rounded border border-border px-2 py-1 hover:bg-muted"><Pencil className="h-3 w-3" /></button>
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
                  <td className="px-3 py-2.5">
                    <select aria-label="Order payment status" value={o.payment_status} onChange={(e) => void patchEntity({ entity: 'order', id: o.id, tenantId: o.tenant_id, paymentStatus: e.target.value }, 'Updating payment...')} className="rounded border border-border bg-background px-2 py-1 text-[11px]">
                      {['unpaid', 'pending_verification', 'partial', 'paid', 'refunded', 'failed'].map((st) => <option key={st} value={st}>{st}</option>)}
                    </select>
                  </td>
                  <td className="px-3 py-2.5">
                    <select aria-label="Order fulfillment status" value={o.fulfillment_status} onChange={(e) => void patchEntity({ entity: 'order', id: o.id, tenantId: o.tenant_id, fulfillmentStatus: e.target.value }, 'Updating order...')} className="rounded border border-border bg-background px-2 py-1 text-[11px]">
                      {['new', 'confirmed', 'packed', 'shipped', 'out_for_delivery', 'delivered', 'completed', 'cancelled'].map((st) => <option key={st} value={st}>{st}</option>)}
                    </select>
                  </td>
                  <td className="px-4 py-2.5 text-right">
                    <div className="inline-flex gap-1.5">
                      <button type="button" aria-label={`Edit order ${o.order_number ?? ''}`} onClick={() => setEditItem({ entity: 'order', id: o.id, tenantId: o.tenant_id, title: o.order_number ?? 'Order', name: o.customer_name ?? '', category: '', phone: o.customer_phone_e164 ?? '', email: o.customer_email ?? '', trackingCode: o.tracking_code ?? '', notes: o.notes ?? '' })} className="rounded border border-border px-2 py-1 hover:bg-muted"><Pencil className="h-3 w-3" /></button>
                      <button type="button" onClick={() => void deleteEntity('order', o.id, o.tenant_id)} aria-label="Delete order" className="rounded border border-red-300/60 px-2 py-1 text-red-700"><Trash2 className="h-3 w-3" /></button>
                    </div>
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
                    <div className="inline-flex gap-1.5">
                      <button type="button" aria-label={`Edit booking ${b.customer_name}`} onClick={() => setEditItem({ entity: 'booking', id: b.id, tenantId: b.tenant_id, title: b.booking_services?.name ?? 'Booking', name: b.customer_name, category: '', phone: b.customer_phone_e164, email: b.customer_email ?? '', trackingCode: '', notes: b.notes ?? '' })} className="rounded border border-border px-2 py-1 hover:bg-muted"><Pencil className="h-3 w-3" /></button>
                      <button type="button" onClick={() => void deleteEntity('booking', b.id, b.tenant_id)} aria-label="Delete booking" className="rounded border border-red-300/60 px-2 py-1 text-red-700"><Trash2 className="h-3 w-3" /></button>
                    </div>
                  </td>
                </tr>
              ))}
              {bookings.length === 0 && <tr><td colSpan={7} className="px-4 py-8 text-center text-muted-foreground">No bookings found.</td></tr>}
            </tbody>
          </table>
        )}
      </div>

      {/* Super Admin Create Modal */}
      <AdminModal open={createOpen} onClose={() => setCreateOpen(false)} title={`Create ${sub === 'products' ? 'Product / Service' : sub === 'orders' ? 'Order' : 'Booking'}`} size="md" busy={busyKey === 'adm-com:create'}>
        <form onSubmit={(e) => void handleCreateSubmit(e)} className="space-y-3 text-xs">
          <label className="block font-medium">Company / Tenant *
            <select required value={cTenant} onChange={(e) => setCTenant(e.target.value)} className="mt-1 w-full rounded border border-border bg-background px-3 py-2 text-sm">
              {tenants.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select>
          </label>
          {sub === 'products' ? (
            <>
              <label className="block font-medium">Name *<input required value={cName} onChange={(e) => setCName(e.target.value)} className="mt-1 w-full rounded border border-border bg-background px-3 py-2 text-sm" /></label>
              <div className="grid grid-cols-2 gap-2">
                <label className="font-medium">Type<select value={cType} onChange={(e) => setCType(e.target.value as 'physical' | 'digital' | 'service')} className="mt-1 w-full rounded border border-border bg-background px-3 py-2 text-sm"><option value="physical">Physical</option><option value="digital">Digital</option><option value="service">Service</option></select></label>
                <label className="font-medium">Price<input type="number" min={0} step="0.01" required value={cPrice} onChange={(e) => setCPrice(e.target.value)} className="mt-1 w-full rounded border border-border bg-background px-3 py-2 text-sm" /></label>
              </div>
              <label className="block font-medium">SKU (optional)<input value={cSku} onChange={(e) => setCSku(e.target.value.toUpperCase())} className="mt-1 w-full rounded border border-border bg-background px-3 py-2 text-sm" /></label>
            </>
          ) : sub === 'orders' ? (
            <>
              <label className="block font-medium">Product SKU *<input required value={cSku} onChange={(e) => setCSku(e.target.value.toUpperCase())} placeholder="e.g. SKU-H-01" className="mt-1 w-full rounded border border-border bg-background px-3 py-2 text-sm" /></label>
              <label className="block font-medium">Customer Name *<input required value={cCustName} onChange={(e) => setCCustName(e.target.value)} className="mt-1 w-full rounded border border-border bg-background px-3 py-2 text-sm" /></label>
              <div className="grid grid-cols-2 gap-2">
                <label className="font-medium">Phone<input value={cCustPhone} onChange={(e) => setCCustPhone(e.target.value)} className="mt-1 w-full rounded border border-border bg-background px-3 py-2 text-sm" /></label>
                <label className="font-medium">Email<input type="email" value={cCustEmail} onChange={(e) => setCCustEmail(e.target.value)} className="mt-1 w-full rounded border border-border bg-background px-3 py-2 text-sm" /></label>
              </div>
            </>
          ) : (
            <>
              <label className="block font-medium">Booking Service *
                <select required value={cServiceId} onChange={(e) => setCServiceId(e.target.value)} className="mt-1 w-full rounded border border-border bg-background px-3 py-2 text-sm">
                  <option value="">Choose service...</option>
                  {tenantSvcs.map((s) => <option key={s.id} value={s.id}>{s.name} ({s.booking_kind} · {s.duration_minutes}m)</option>)}
                </select>
              </label>
              <label className="block font-medium">Customer Name *<input required value={cCustName} onChange={(e) => setCCustName(e.target.value)} className="mt-1 w-full rounded border border-border bg-background px-3 py-2 text-sm" /></label>
              <div className="grid grid-cols-2 gap-2">
                <label className="font-medium">Phone *<input required value={cCustPhone} onChange={(e) => setCCustPhone(e.target.value)} className="mt-1 w-full rounded border border-border bg-background px-3 py-2 text-sm" /></label>
                <label className="font-medium">Date &amp; Time *<input required type="datetime-local" value={cStartLocal} onChange={(e) => setCStartLocal(e.target.value)} className="mt-1 w-full rounded border border-border bg-background px-3 py-2 text-sm" /></label>
              </div>
            </>
          )}
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setCreateOpen(false)} className="rounded-lg border border-border px-4 py-2 font-semibold">Cancel</button>
            <button type="submit" className="rounded-lg bg-[#006B5C] px-4 py-2 font-semibold text-white">Create</button>
          </div>
        </form>
      </AdminModal>

      {/* Super Admin Edit Modal */}
      <AdminModal open={Boolean(editItem)} onClose={() => setEditItem(null)} title={`Edit · ${editItem?.title ?? ''}`} size="md" busy={busyKey === 'adm-com:patch'}>
        {editItem && (
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (editItem.entity === 'product') {
                await patchEntity({ entity: 'product', id: editItem.id, tenantId: editItem.tenantId, name: editItem.name, category: editItem.category }, 'Saving item...');
              } else if (editItem.entity === 'order') {
                await patchEntity({ entity: 'order', id: editItem.id, tenantId: editItem.tenantId, customerName: editItem.name, customerPhone: editItem.phone || null, customerEmail: editItem.email || '', trackingCode: editItem.trackingCode || null, notes: editItem.notes || null }, 'Saving order...');
              } else {
                await patchEntity({ entity: 'booking', id: editItem.id, tenantId: editItem.tenantId, customerName: editItem.name, customerPhone: editItem.phone || null, customerEmail: editItem.email || '', notes: editItem.notes || null }, 'Saving booking...');
              }
              setEditItem(null);
            }}
            className="space-y-3 text-xs"
          >
            <label className="block font-medium">{editItem.entity === 'product' ? 'Item Name' : 'Customer Name'}<input required value={editItem.name} onChange={(e) => setEditItem({ ...editItem, name: e.target.value })} className="mt-1 w-full rounded border border-border bg-background px-3 py-2 text-sm" /></label>
            {editItem.entity === 'product' ? (
              <label className="block font-medium">Category<input value={editItem.category} onChange={(e) => setEditItem({ ...editItem, category: e.target.value })} className="mt-1 w-full rounded border border-border bg-background px-3 py-2 text-sm" /></label>
            ) : (
              <>
                <div className="grid grid-cols-2 gap-2">
                  <label className="font-medium">Phone<input value={editItem.phone} onChange={(e) => setEditItem({ ...editItem, phone: e.target.value })} className="mt-1 w-full rounded border border-border bg-background px-3 py-2 text-sm" /></label>
                  <label className="font-medium">Email<input type="email" value={editItem.email} onChange={(e) => setEditItem({ ...editItem, email: e.target.value })} className="mt-1 w-full rounded border border-border bg-background px-3 py-2 text-sm" /></label>
                </div>
                {editItem.entity === 'order' && (
                  <label className="block font-medium">Tracking Code<input value={editItem.trackingCode} onChange={(e) => setEditItem({ ...editItem, trackingCode: e.target.value })} className="mt-1 w-full rounded border border-border bg-background px-3 py-2 text-sm" /></label>
                )}
                <label className="block font-medium">Notes<textarea rows={2} value={editItem.notes} onChange={(e) => setEditItem({ ...editItem, notes: e.target.value })} className="mt-1 w-full rounded border border-border bg-background px-3 py-2 text-sm" /></label>
              </>
            )}
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setEditItem(null)} className="rounded-lg border border-border px-4 py-2 font-semibold">Cancel</button>
              <button type="submit" className="rounded-lg bg-[#006B5C] px-4 py-2 font-semibold text-white">Save Changes</button>
            </div>
          </form>
        )}
      </AdminModal>
    </div>
  );
}
