'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import {
  BarChart3,
  Copy,
  ExternalLink,
  FileDown,
  ImagePlus,
  Loader2,
  MessageCircle,
  Package,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Settings2,
  ShoppingBag,
  Trash2,
} from 'lucide-react';
import { StatusBadge } from '@/components/bizvoxa/status-badge';
import { ShareQrCard } from '@/components/bizvoxa/share-qr-card';
import { CommerceAnalyticsDashboard } from '@/components/bizvoxa/commerce-analytics-dashboard';
import { useGlobalConfig } from '@/components/bizvoxa/global-config-provider';
import {
  AdminFeedbackBanner,
  AdminModal,
  readApiJson,
  useAdminAction,
} from '@/components/bizvoxa/super-admin/admin-ui';
import { buildShopLinkMessage, type CommerceConfig, type CommercePaymentMode, type FulfillmentMode, type FulfillmentStatus, type ItemType } from '@/lib/commerce/store-config';
import { buildWhatsAppShareUrl } from '@/lib/booking/share';
import { toMinorUnits } from '@/lib/currency/global';

interface ProductVariantRow {
  id?: string;
  sku: string;
  title: string;
  price_minor: number;
  compare_at_price_minor?: number | null;
  currency: string;
  track_inventory: boolean;
  stock_qty: number;
  is_active: boolean;
  image_url?: string | null;
}

interface ProductRow {
  id: string;
  name: string;
  description: string;
  item_type: ItemType;
  category: string;
  fulfillment_mode: FulfillmentMode;
  image_url: string | null;
  service_duration_minutes: number | null;
  booking_service_id: string | null;
  payment_mode: CommercePaymentMode;
  deposit_value: number;
  is_featured: boolean;
  is_active: boolean;
  sort_order: number;
  product_variants: ProductVariantRow[];
}

interface OrderItemRow {
  id: string;
  sku_snapshot: string;
  name_snapshot: string;
  unit_price_minor_snapshot: number;
  quantity: number;
  line_total_minor: number;
}

interface OrderEventRow {
  id: string;
  event_type: string;
  from_status?: string | null;
  to_status?: string | null;
  note?: string | null;
  created_at: string;
}

interface OrderRow {
  id: string;
  order_number: string | null;
  channel: string;
  customer_name: string | null;
  customer_phone_e164: string | null;
  customer_email: string | null;
  shipping_address: string | null;
  notes: string | null;
  status: string;
  payment_status: string;
  fulfillment_status: FulfillmentStatus;
  tracking_code: string | null;
  tracking_url: string | null;
  payment_intent_id: string | null;
  subtotal_minor: number;
  discount_minor: number;
  tax_minor: number;
  shipping_minor: number;
  total_minor: number;
  amount_payable_now_minor: number;
  amount_paid_minor: number;
  currency: string;
  created_at: string;
  order_items: OrderItemRow[];
}

interface SettingsPayload {
  tenantId: string;
  tenantName: string;
  slug: string;
  shopUrl: string;
  bookingUrl: string;
  currency: string;
  whatsappNumber: string;
  config: CommerceConfig;
  paymentOptions: Array<{ connectionId: string; provider: string; label: string; isOffline: boolean }>;
  bookingServices: Array<{ id: string; name: string; booking_kind: string; duration_minutes: number }>;
}

interface VariantDraft {
  id?: string;
  sku: string;
  title: string;
  priceMajor: string;
  compareAtMajor: string;
  trackInventory: boolean;
  stockQty: string;
  isActive: boolean;
}

const FULFILLMENT_OPTIONS: FulfillmentStatus[] = [
  'new',
  'confirmed',
  'packed',
  'shipped',
  'out_for_delivery',
  'delivered',
  'completed',
  'cancelled',
];

function paymentBadgeClass(status: string): string {
  switch (status) {
    case 'paid':
      return 'bg-[#E6F4EE] text-[#00473D]';
    case 'partial':
      return 'bg-[#EEF3FF] text-[#1D4ED8]';
    case 'pending_verification':
      return 'bg-amber-500/15 text-amber-900 dark:text-amber-300';
    case 'failed':
    case 'refunded':
      return 'bg-[#FFEDE9] text-[#5D1807]';
    default:
      return 'bg-muted text-foreground';
  }
}

export function CommerceConsole() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { currencies, defaultCurrency, selectedCurrency, formatMinor } = useGlobalConfig();
  const activeCurrency = selectedCurrency || defaultCurrency || 'INR';

  const rawTab = searchParams.get('tab') ?? 'products';
  const tab: 'products' | 'orders' | 'dashboard' =
    rawTab === 'orders' ? 'orders' : rawTab === 'dashboard' ? 'dashboard' : 'products';
  const setTab = useCallback(
    (next: 'products' | 'orders' | 'dashboard') => {
      const p = new URLSearchParams(searchParams.toString());
      p.set('tab', next);
      router.replace(`/commerce?${p.toString()}`, { scroll: false });
    },
    [router, searchParams]
  );

  const [settings, setSettings] = useState<SettingsPayload | null>(null);
  const [products, setProducts] = useState<ProductRow[]>([]);
  const [orders, setOrders] = useState<OrderRow[]>([]);
  const [searchTerm, setSearchTerm] = useState('');
  const [typeFilter, setTypeFilter] = useState<'all' | 'physical' | 'digital' | 'service' | 'oos'>('all');
  const [orderFilter, setOrderFilter] = useState<string>('all');
  const { busyKey, isBusy, feedback, setFeedback, clearFeedback, runAction } = useAdminAction();

  // Product modal state
  const [productModalOpen, setProductModalOpen] = useState(false);
  const [editingProduct, setEditingProduct] = useState<ProductRow | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<ProductRow | null>(null);
  const [pName, setPName] = useState('');
  const [pDesc, setPDesc] = useState('');
  const [pType, setPType] = useState<ItemType>('physical');
  const [pCategory, setPCategory] = useState('');
  const [pFulfill, setPFulfill] = useState<FulfillmentMode>('delivery');
  const [pImageUrl, setPImageUrl] = useState('');
  const [pUploading, setPUploading] = useState(false);
  const [pDuration, setPDuration] = useState('30');
  const [pBookingSvcId, setPBookingSvcId] = useState('');
  const [pPayMode, setPPayMode] = useState<CommercePaymentMode>('online_full');
  const [pDepositVal, setPDepositVal] = useState('0');
  const [pFeatured, setPFeatured] = useState(false);
  const [pActive, setPActive] = useState(true);
  const [pVariants, setPVariants] = useState<VariantDraft[]>([
    { sku: '', title: 'Default', priceMajor: '499', compareAtMajor: '', trackInventory: true, stockQty: '10', isActive: true },
  ]);

  // Settings modal state
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [cfgDraft, setCfgDraft] = useState<CommerceConfig | null>(null);

  // Order detail / create modals
  const [activeOrder, setActiveOrder] = useState<(OrderRow & { events?: OrderEventRow[] }) | null>(null);
  const [oNextStatus, setONextStatus] = useState<FulfillmentStatus>('confirmed');
  const [oTrackCode, setOTrackCode] = useState('');
  const [oTrackUrl, setOTrackUrl] = useState('');
  const [oCustName, setOCustName] = useState('');
  const [oCustPhone, setOCustPhone] = useState('');
  const [oCustEmail, setOCustEmail] = useState('');
  const [oShipAddr, setOShipAddr] = useState('');
  const [oNotes, setONotes] = useState('');
  const [oOfflineRef, setOOfflineRef] = useState('');
  const [oNotify, setONotify] = useState(true);
  const [deleteOrderTarget, setDeleteOrderTarget] = useState<OrderRow | null>(null);
  const [createOrderOpen, setCreateOrderOpen] = useState(false);
  const [coName, setCoName] = useState('');
  const [coPhone, setCoPhone] = useState('');
  const [coEmail, setCoEmail] = useState('');
  const [coSku, setCoSku] = useState('');
  const [coQty, setCoQty] = useState('1');
  const [coAddr, setCoAddr] = useState('');

  const loadAll = useCallback(async () => {
    const [sRes, pRes, oRes] = await Promise.all([
      fetch('/api/v1/commerce-settings', { cache: 'no-store' }),
      fetch('/api/v1/products', { cache: 'no-store' }),
      fetch('/api/v1/orders', { cache: 'no-store' }),
    ]);
    const errs: string[] = [];
    if (sRes.ok) {
      const sData = (await sRes.json()) as SettingsPayload;
      setSettings(sData);
      setCfgDraft(sData.config);
    } else if (sRes.status !== 403) errs.push(`Settings (${sRes.status})`);
    if (pRes.ok) setProducts(((await pRes.json()) as { data?: ProductRow[] }).data ?? []);
    else if (pRes.status !== 403) errs.push(`Products (${pRes.status})`);
    if (oRes.ok) setOrders(((await oRes.json()) as { data?: OrderRow[] }).data ?? []);
    else if (oRes.status !== 403) errs.push(`Orders (${oRes.status})`);
    if (errs.length > 0) {
      setFeedback({ tone: 'err', text: `Could not load ${errs.join(', ')}. Please click Refresh.` });
    }
  }, [setFeedback]);

  useEffect(() => {
    let cancelled = false;
    async function init() {
      try {
        await loadAll();
      } catch {
        if (!cancelled) setFeedback({ tone: 'err', text: 'Unable to reach commerce API endpoints.' });
      }
    }
    void init();
    return () => { cancelled = true; };
  }, [loadAll, setFeedback]);

  function openNewProduct(defaultType: ItemType = 'physical') {
    setEditingProduct(null);
    setPName('');
    setPDesc('');
    setPType(defaultType);
    setPCategory('');
    setPFulfill(defaultType === 'physical' ? 'delivery' : 'digital');
    setPImageUrl('');
    setPDuration('30');
    setPBookingSvcId('');
    setPPayMode(settings?.config.defaultPaymentMode ?? 'online_full');
    setPDepositVal(String(settings?.config.defaultDepositValue ?? 0));
    setPFeatured(false);
    setPActive(true);
    setPVariants([
      {
        sku: '',
        title: 'Default',
        priceMajor: '499',
        compareAtMajor: '',
        trackInventory: defaultType === 'physical',
        stockQty: defaultType === 'physical' ? '10' : '0',
        isActive: true,
      },
    ]);
    setProductModalOpen(true);
  }

  function openEditProduct(p: ProductRow) {
    setEditingProduct(p);
    setPName(p.name);
    setPDesc(p.description ?? '');
    setPType(p.item_type);
    setPCategory(p.category ?? '');
    setPFulfill(p.fulfillment_mode);
    setPImageUrl(p.image_url ?? '');
    setPDuration(String(p.service_duration_minutes ?? 30));
    setPBookingSvcId(p.booking_service_id ?? '');
    setPPayMode(p.payment_mode);
    setPDepositVal(p.payment_mode === 'deposit_fixed' ? String(p.deposit_value / 100) : String(p.deposit_value));
    setPFeatured(p.is_featured);
    setPActive(p.is_active);
    setPVariants(
      p.product_variants.length > 0
        ? p.product_variants.map((v) => ({
            id: v.id,
            sku: v.sku,
            title: v.title,
            priceMajor: (Number(v.price_minor) / 100).toFixed(2).replace(/\.00$/, ''),
            compareAtMajor: v.compare_at_price_minor ? (Number(v.compare_at_price_minor) / 100).toFixed(2).replace(/\.00$/, '') : '',
            trackInventory: v.track_inventory,
            stockQty: String(v.stock_qty),
            isActive: v.is_active,
          }))
        : [{ sku: '', title: 'Default', priceMajor: '0', compareAtMajor: '', trackInventory: p.item_type === 'physical', stockQty: '0', isActive: true }]
    );
    setProductModalOpen(true);
  }

  async function handleImageUpload(file: File | null) {
    if (!file) return;
    setPUploading(true);
    try {
      const fd = new FormData();
      fd.append('purpose', 'product_image');
      fd.append('file', file);
      const res = await fetch('/api/payments/media', { method: 'POST', body: fd });
      const body = await readApiJson<{ publicUrl?: string; error?: string }>(res, 'Image upload failed');
      if (body.publicUrl) {
        setPImageUrl(body.publicUrl);
        setFeedback({ tone: 'ok', text: 'Image uploaded securely.' });
      }
    } catch (err) {
      setFeedback({ tone: 'err', text: err instanceof Error ? err.message : 'Image upload failed.' });
    } finally {
      setPUploading(false);
    }
  }

  async function handleSaveProduct(e: React.FormEvent) {
    e.preventDefault();
    const cur = settings?.currency || activeCurrency;
    const depositMinor =
      pPayMode === 'deposit_fixed'
        ? toMinorUnits(pDepositVal || '0', cur, currencies)
        : Math.max(0, Math.round(Number(pDepositVal || '0')));

    const payload = {
      name: pName.trim(),
      description: pDesc.trim(),
      itemType: pType,
      category: pCategory.trim(),
      fulfillmentMode: pType === 'physical' ? pFulfill : 'digital',
      imageUrl: pImageUrl.trim() || null,
      serviceDurationMinutes: pType === 'service' ? Math.max(5, Number(pDuration || '30')) : null,
      bookingServiceId: pType === 'service' && pBookingSvcId ? pBookingSvcId : null,
      paymentMode: pPayMode,
      depositValue: depositMinor,
      isFeatured: pFeatured,
      isActive: pActive,
      variants: pVariants.map((v) => ({
        ...(v.id ? { id: v.id } : {}),
        sku: v.sku.trim() || `${pName.replace(/[^A-Z0-9]/gi, '').toUpperCase().slice(0, 5) || 'ITEM'}-${Math.floor(Math.random() * 900 + 100)}`,
        title: v.title.trim() || 'Default',
        priceMinor: Math.max(0, toMinorUnits(v.priceMajor || '0', cur, currencies)),
        compareAtPriceMinor: v.compareAtMajor.trim() ? Math.max(0, toMinorUnits(v.compareAtMajor, cur, currencies)) : null,
        currency: cur,
        trackInventory: pType === 'physical' ? v.trackInventory : false,
        stockQty: pType === 'physical' ? Math.max(0, Math.floor(Number(v.stockQty || '0'))) : 0,
        isActive: v.isActive,
      })),
    };

    const ok = await runAction(
      'prod:save',
      editingProduct ? 'Updating item...' : 'Creating item...',
      async () => {
        const res = await fetch(
          editingProduct ? `/api/v1/products/${editingProduct.id}` : '/api/v1/products',
          {
            method: editingProduct ? 'PATCH' : 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(payload),
          }
        );
        await readApiJson(res, 'Could not save product/service');
        await loadAll();
        return true;
      },
      editingProduct ? 'Product / service updated.' : 'Product / service added to your catalogue.'
    );
    if (ok) setProductModalOpen(false);
  }

  async function handleDeleteProduct() {
    if (!deleteTarget) return;
    const ok = await runAction(
      `prod:del:${deleteTarget.id}`,
      `Deleting ${deleteTarget.name}...`,
      async () => {
        const res = await fetch(`/api/v1/products/${deleteTarget.id}`, { method: 'DELETE' });
        await readApiJson(res, 'Could not delete item');
        await loadAll();
        return true;
      },
      'Item removed from catalogue.'
    );
    if (ok) setDeleteTarget(null);
  }

  async function handleSaveSettings(e: React.FormEvent) {
    e.preventDefault();
    if (!cfgDraft) return;
    const ok = await runAction(
      'cfg:save',
      'Saving storefront settings...',
      async () => {
        const res = await fetch('/api/v1/commerce-settings', {
          method: 'PUT',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(cfgDraft),
        });
        await readApiJson(res, 'Could not save settings');
        await loadAll();
        return true;
      },
      'Storefront settings updated.'
    );
    if (ok) setSettingsOpen(false);
  }

  async function openOrderDetail(o: OrderRow) {
    setActiveOrder(o);
    setONextStatus(o.fulfillment_status);
    setOTrackCode(o.tracking_code ?? '');
    setOTrackUrl(o.tracking_url ?? '');
    setOCustName(o.customer_name ?? '');
    setOCustPhone(o.customer_phone_e164 ?? '');
    setOCustEmail(o.customer_email ?? '');
    setOShipAddr(o.shipping_address ?? '');
    setONotes(o.notes ?? '');
    setOOfflineRef('');
    const res = await fetch(`/api/v1/orders/${o.id}`, { cache: 'no-store' });
    if (res.ok) {
      const body = (await res.json()) as { data?: OrderRow & { events?: OrderEventRow[] } };
      if (body.data) setActiveOrder(body.data);
    }
  }

  async function handleUpdateOrder(opts: { generatePaymentLink?: boolean; markOfflinePaid?: boolean; forceStatus?: FulfillmentStatus } = {}) {
    if (!activeOrder) return;
    const statusToSave = opts.forceStatus ?? oNextStatus;
    await runAction(
      opts.generatePaymentLink ? 'ord:paylink' : opts.markOfflinePaid ? 'ord:markpaid' : 'ord:update',
      opts.generatePaymentLink
        ? 'Generating tenant payment link...'
        : opts.markOfflinePaid
          ? 'Verifying manual payment & confirming order...'
          : 'Updating order & notifying customer...',
      async () => {
        const res = await fetch(`/api/v1/orders/${activeOrder.id}`, {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            fulfillmentStatus: statusToSave,
            trackingCode: oTrackCode.trim() || null,
            trackingUrl: oTrackUrl.trim() || null,
            customerName: oCustName.trim() || undefined,
            customerPhone: oCustPhone.trim() || null,
            customerEmail: oCustEmail.trim() || '',
            shippingAddress: oShipAddr.trim() || null,
            notes: oNotes.trim() || null,
            notifyCustomer: oNotify,
            generatePaymentLink: Boolean(opts.generatePaymentLink),
            markOfflinePaid: Boolean(opts.markOfflinePaid),
            offlineRefNote: oOfflineRef.trim() || undefined,
          }),
        });
        const body = await readApiJson<{ error?: string; data?: OrderRow; checkout?: { checkoutUrl?: string | null; publicResultUrl?: string } }>(
          res,
          'Could not update order'
        );
        await loadAll();
        if (body.data) {
          const freshRes = await fetch(`/api/v1/orders/${activeOrder.id}`, { cache: 'no-store' });
          if (freshRes.ok) {
            const fresh = (await freshRes.json()) as { data?: OrderRow & { events?: OrderEventRow[] } };
            if (fresh.data) {
              setActiveOrder(fresh.data);
              setONextStatus(fresh.data.fulfillment_status);
            }
          }
        }
        const payLink = body.checkout?.checkoutUrl ?? body.checkout?.publicResultUrl;
        if (payLink) {
          try { await navigator.clipboard.writeText(payLink); } catch { /* ignore */ }
        }
        return payLink;
      },
      opts.generatePaymentLink
        ? 'Payment link created & copied to clipboard.'
        : opts.markOfflinePaid
          ? 'Payment marked verified and customer notified!'
          : 'Order updated.'
    );
  }

  async function handleQuickOrderStatus(o: OrderRow, next: FulfillmentStatus) {
    await runAction(
      `ord:q:${o.id}`,
      `Updating order to ${next}...`,
      async () => {
        const res = await fetch(`/api/v1/orders/${o.id}`, {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ fulfillmentStatus: next, notifyCustomer: true }),
        });
        await readApiJson(res, 'Could not update order status');
        await loadAll();
        return true;
      },
      `Order ${o.order_number ?? ''} marked ${next}.`
    );
  }

  async function handleDeleteOrder() {
    if (!deleteOrderTarget) return;
    const ok = await runAction(
      `ord:del:${deleteOrderTarget.id}`,
      'Deleting order...',
      async () => {
        const res = await fetch(`/api/v1/orders/${deleteOrderTarget.id}`, { method: 'DELETE' });
        await readApiJson(res, 'Could not delete order');
        await loadAll();
        return true;
      },
      'Order deleted and reserved stock released.'
    );
    if (ok) {
      setDeleteOrderTarget(null);
      setActiveOrder(null);
    }
  }

  async function handleCreateManualOrder(e: React.FormEvent) {
    e.preventDefault();
    const ok = await runAction(
      'ord:create',
      'Creating order with atomic stock reservation...',
      async () => {
        const res = await fetch('/api/v1/orders', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            customerName: coName.trim(),
            customerPhone: coPhone.trim() || undefined,
            customerEmail: coEmail.trim() || undefined,
            shippingAddress: coAddr.trim() || undefined,
            items: [{ sku: coSku, quantity: Math.max(1, Number(coQty || '1')) }],
            channel: 'dashboard',
            initiatePayment: Boolean(settings?.paymentOptions?.length),
          }),
        });
        await readApiJson(res, 'Could not create order');
        await loadAll();
        return true;
      },
      'Order created and inventory reserved atomically.'
    );
    if (ok) {
      setCreateOrderOpen(false);
      setCoName(''); setCoPhone(''); setCoEmail(''); setCoAddr(''); setCoQty('1');
    }
  }

  const allSkus = useMemo(() => {
    const rows: Array<{ sku: string; label: string; priceMinor: number; currency: string }> = [];
    for (const p of products) {
      for (const v of p.product_variants ?? []) {
        if (v.is_active) {
          rows.push({
            sku: v.sku,
            label: v.title === 'Default' ? `${p.name} (${v.sku})` : `${p.name} - ${v.title} (${v.sku})`,
            priceMinor: Number(v.price_minor),
            currency: v.currency,
          });
        }
      }
    }
    return rows;
  }, [products]);

  const filteredProducts = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return products.filter((p) => {
      if (typeFilter === 'oos') {
        const hasOos = p.product_variants?.some((v) => v.track_inventory && v.stock_qty <= 0);
        if (!hasOos) return false;
      } else if (typeFilter !== 'all' && p.item_type !== typeFilter) return false;
      if (!q) return true;
      return (
        p.name.toLowerCase().includes(q) ||
        (p.category ?? '').toLowerCase().includes(q) ||
        p.product_variants?.some((v) => v.sku.toLowerCase().includes(q))
      );
    });
  }, [products, searchTerm, typeFilter]);

  const filteredOrders = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return orders.filter((o) => {
      if (orderFilter !== 'all' && o.fulfillment_status !== orderFilter && o.payment_status !== orderFilter) return false;
      if (!q) return true;
      return (
        (o.order_number ?? '').toLowerCase().includes(q) ||
        (o.customer_name ?? '').toLowerCase().includes(q) ||
        (o.customer_phone_e164 ?? '').toLowerCase().includes(q)
      );
    });
  }, [orders, searchTerm, orderFilter]);

  const orderKpis = useMemo(() => {
    let paid = 0;
    let pending = 0;
    let fulfilled = 0;
    for (const o of orders) {
      if (o.payment_status === 'paid' || o.payment_status === 'partial') paid++;
      else if (o.fulfillment_status !== 'cancelled') pending++;
      if (o.fulfillment_status === 'delivered' || o.fulfillment_status === 'completed') fulfilled++;
    }
    return { total: orders.length, pending, paid, fulfilled };
  }, [orders]);

  const waShopHref = settings?.whatsappNumber
    ? buildWhatsAppShareUrl({ phone: settings.whatsappNumber, message: 'SHOP' })
    : '';
  const waTrackHref = settings?.whatsappNumber
    ? buildWhatsAppShareUrl({ phone: settings.whatsappNumber, message: 'MY ORDERS' })
    : '';

  return (
    <div className="space-y-6 p-4 sm:p-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-2xl font-bold text-foreground">Catalogue &amp; Orders</h1>
            <StatusBadge status="beta" />
          </div>
          <p className="mt-1 text-sm text-muted-foreground">
            Manage physical/digital products &amp; services, share your storefront URL &amp; QR code, accept WhatsApp orders, and track payments &amp; fulfilment.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setSettingsOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-card px-3 py-1.5 text-xs font-semibold text-foreground hover:bg-muted"
          >
            <Settings2 className="h-3.5 w-3.5" aria-hidden="true" />
            Store Settings
          </button>
          <button
            type="button"
            disabled={isBusy}
            onClick={() => void runAction('refresh', 'Refreshing catalogue & orders...', loadAll, 'Data refreshed.')}
            className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-card px-3 py-1.5 text-xs font-medium text-foreground hover:bg-muted disabled:opacity-60"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${busyKey === 'refresh' ? 'animate-spin' : ''}`} aria-hidden="true" />
            Refresh
          </button>
        </div>
      </div>

      <AdminFeedbackBanner feedback={feedback} onDismiss={clearFeedback} />

      {/* Shareable Storefront URL + QR Code + WhatsApp Commerce Banner */}
      {settings?.shopUrl && (
        <div className="space-y-3">
          <ShareQrCard
            url={settings.shopUrl}
            title="Your Shareable Storefront URL, QR Code & WhatsApp Shop"
            subtitle={`Visitors can scan this QR code, open your link directly, or message SHOP / ORDER / MY ORDERS on WhatsApp — isolated to ${settings.tenantName}.`}
            shareText={buildShopLinkMessage({ businessName: settings.tenantName, shopUrl: settings.shopUrl })}
            filenameSlug={settings.slug || 'bizvoxa-shop'}
            openLabel="Open Store"
          />
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#009F88]/30 bg-[#E6F4EE]/50 px-4 py-2.5 text-xs text-[#00473D] dark:bg-[#009F88]/10 dark:text-[#6EE7B7]">
            <span>
              <strong>WhatsApp Commerce Active:</strong> Send <code className="font-mono font-bold">SHOP</code>, <code className="font-mono font-bold">ORDER</code>, or <code className="font-mono font-bold">MY ORDERS</code> on WhatsApp for interactive browsing, atomic checkout, payment links &amp; tracking.
            </span>
            <div className="flex flex-wrap items-center gap-2">
              {waShopHref && (
                <a href={waShopHref} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 rounded-md border border-[#006B5C]/40 bg-white px-2.5 py-1 font-semibold text-[#00473D] hover:bg-[#E6F4EE]">
                  <MessageCircle className="h-3 w-3" aria-hidden="true" />
                  WA Shop Link
                </a>
              )}
              {waTrackHref && (
                <a href={waTrackHref} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 rounded-md border border-[#006B5C]/40 bg-white px-2.5 py-1 font-semibold text-[#00473D] hover:bg-[#E6F4EE]">
                  WA Order Tracker
                </a>
              )}
              <Link href="/bookings" className="inline-flex items-center gap-1 font-semibold underline">
                Open Bookings →
              </Link>
            </div>
          </div>
        </div>
      )}

      {/* Navigation Tabs & Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-2" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'products'}
            onClick={() => setTab('products')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold transition ${
              tab === 'products' ? 'bg-[#006B5C] text-white' : 'border border-border bg-card text-foreground hover:bg-muted'
            }`}
          >
            <Package className="h-3.5 w-3.5" aria-hidden="true" />
            Products &amp; Services ({products.length})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'orders'}
            onClick={() => setTab('orders')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold transition ${
              tab === 'orders' ? 'bg-[#006B5C] text-white' : 'border border-border bg-card text-foreground hover:bg-muted'
            }`}
          >
            <ShoppingBag className="h-3.5 w-3.5" aria-hidden="true" />
            Orders &amp; Tracking ({orders.length})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'dashboard'}
            onClick={() => setTab('dashboard')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold transition ${
              tab === 'dashboard' ? 'bg-[#006B5C] text-white' : 'border border-border bg-card text-foreground hover:bg-muted'
            }`}
          >
            <BarChart3 className="h-3.5 w-3.5" aria-hidden="true" />
            Dashboard &amp; Reports
          </button>
        </div>

        {tab !== 'dashboard' && (
          <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
            <input
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              placeholder={tab === 'products' ? 'Search name, SKU, category...' : 'Search ORD ref, customer...'}
              className="rounded-lg border border-border bg-background py-1.5 pl-8 pr-3 text-xs text-foreground"
            />
          </div>
          {tab === 'products' ? (
            <>
              <button
                type="button"
                onClick={() => openNewProduct('physical')}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#006B5C] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#00584B]"
              >
                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                Add Product
              </button>
              <button
                type="button"
                onClick={() => openNewProduct('service')}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#006B5C] px-3 py-1.5 text-xs font-semibold text-[#006B5C] hover:bg-[#E6F4EE]/50"
              >
                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                Add Service
              </button>
            </>
          ) : (
            <button
              type="button"
              disabled={allSkus.length === 0}
              onClick={() => {
                setCoSku(allSkus[0]?.sku ?? '');
                setCreateOrderOpen(true);
              }}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#006B5C] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#00584B] disabled:opacity-50"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              Create Order
            </button>
          )}
        </div>
        )}
      </div>

      {/* DASHBOARD & REPORTS TAB */}
      {tab === 'dashboard' && <CommerceAnalyticsDashboard />}

      {/* PRODUCTS & SERVICES TAB */}
      {tab === 'products' && (
        <div className="space-y-4">
          <div className="flex flex-wrap gap-1.5">
            {([
              ['all', 'All'],
              ['physical', 'Physical'],
              ['digital', 'Digital'],
              ['service', 'Services'],
              ['oos', 'Out of Stock'],
            ] as const).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setTypeFilter(key)}
                className={`rounded-full px-3 py-1 text-[11px] font-semibold ${
                  typeFilter === key ? 'bg-[#101828] text-white dark:bg-[#00BFA6] dark:text-[#0B1220]' : 'border border-border bg-card text-muted-foreground hover:bg-muted'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="overflow-x-auto rounded-xl border border-border bg-card">
            <table className="min-w-full divide-y divide-border text-xs">
              <thead className="bg-muted/40 text-left text-[11px] font-semibold uppercase text-muted-foreground">
                <tr>
                  <th className="px-4 py-3">Item</th>
                  <th className="px-3 py-3">Type</th>
                  <th className="px-3 py-3">Pricing</th>
                  <th className="px-3 py-3">Stock / Duration</th>
                  <th className="px-3 py-3">Payment Mode</th>
                  <th className="px-3 py-3">Status</th>
                  <th className="px-4 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {filteredProducts.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="px-4 py-10 text-center text-muted-foreground">
                      No catalogue items found. Click &ldquo;Add Product&rdquo; or &ldquo;Add Service&rdquo; to publish your first item.
                    </td>
                  </tr>
                ) : (
                  filteredProducts.map((p) => {
                    const v0 = p.product_variants?.[0];
                    const totalStock = p.product_variants?.reduce((acc, v) => acc + (v.track_inventory ? v.stock_qty : 0), 0) ?? 0;
                    const tracked = p.product_variants?.some((v) => v.track_inventory);
                    return (
                      <tr key={p.id} className="hover:bg-muted/20">
                        <td className="px-4 py-3">
                          <div className="flex items-center gap-3">
                            {p.image_url ? (
                              // eslint-disable-next-line @next/next/no-img-element
                              <img src={p.image_url} alt={p.name} className="h-10 w-10 rounded-lg border border-border object-cover" />
                            ) : (
                              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-border bg-muted text-muted-foreground">
                                <Package className="h-4 w-4" aria-hidden="true" />
                              </div>
                            )}
                            <div className="min-w-0">
                              <p className="font-semibold text-foreground">{p.name}</p>
                              <p className="truncate font-mono text-[10px] text-muted-foreground">
                                {p.category || 'Uncategorized'} · {p.product_variants?.length ?? 0} SKU{p.product_variants?.length === 1 ? '' : 's'}
                              </p>
                            </div>
                          </div>
                        </td>
                        <td className="px-3 py-3 capitalize">{p.item_type}</td>
                        <td className="px-3 py-3 font-mono font-semibold text-foreground">
                          {v0 ? formatMinor(Number(v0.price_minor), v0.currency) : '—'}
                        </td>
                        <td className="px-3 py-3 font-mono text-muted-foreground">
                          {p.item_type === 'service'
                            ? `${p.service_duration_minutes ?? 30} mins`
                            : tracked
                              ? totalStock > 0
                                ? `${totalStock} in stock`
                                : 'Out of stock'
                              : 'Unlimited stock'}
                        </td>
                        <td className="px-3 py-3 capitalize">{p.payment_mode.replaceAll('_', ' ')}</td>
                        <td className="px-3 py-3">
                          <span className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${p.is_active ? 'bg-[#E6F4EE] text-[#00473D]' : 'bg-muted text-muted-foreground'}`}>
                            {p.is_active ? 'Active' : 'Hidden'}
                          </span>
                        </td>
                        <td className="px-4 py-3">
                          <div className="flex justify-end gap-1.5">
                            <button type="button" onClick={() => openEditProduct(p)} className="inline-flex items-center gap-1 rounded border border-border px-2 py-1 hover:bg-muted">
                              <Pencil className="h-3 w-3" aria-hidden="true" />
                              Edit
                            </button>
                            <button type="button" onClick={() => setDeleteTarget(p)} aria-label={`Delete ${p.name}`} className="inline-flex items-center rounded border border-red-300/60 px-2 py-1 text-red-700 hover:bg-red-50 dark:text-red-400">
                              <Trash2 className="h-3 w-3" aria-hidden="true" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ORDERS & TRACKING TAB */}
      {tab === 'orders' && (
        <div className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {[
              { label: 'Total Orders', val: orderKpis.total },
              { label: 'Awaiting Payment', val: orderKpis.pending },
              { label: 'Paid / Advance Paid', val: orderKpis.paid },
              { label: 'Fulfilled / Completed', val: orderKpis.fulfilled },
            ].map((k) => (
              <div key={k.label} className="rounded-xl border border-border bg-card p-4">
                <p className="text-[11px] font-medium text-muted-foreground">{k.label}</p>
                <p className="mt-1 text-2xl font-extrabold text-foreground">{k.val}</p>
              </div>
            ))}
          </div>

          <div className="flex flex-wrap gap-1.5">
            {['all', 'unpaid', 'partial', 'paid', 'new', 'confirmed', 'packed', 'shipped', 'delivered', 'cancelled'].map((st) => (
              <button
                key={st}
                type="button"
                onClick={() => setOrderFilter(st)}
                className={`rounded-full px-3 py-1 text-[11px] font-semibold capitalize ${
                  orderFilter === st ? 'bg-[#101828] text-white dark:bg-[#00BFA6] dark:text-[#0B1220]' : 'border border-border bg-card text-muted-foreground hover:bg-muted'
                }`}
              >
                {st}
              </button>
            ))}
          </div>

          <div className="overflow-x-auto rounded-xl border border-border bg-card">
            <table className="min-w-full divide-y divide-border text-xs">
              <thead className="bg-muted/40 text-left text-[11px] font-semibold uppercase text-muted-foreground">
                <tr>
                  <th className="px-4 py-3">Order Ref</th>
                  <th className="px-3 py-3">Customer</th>
                  <th className="px-3 py-3">Channel</th>
                  <th className="px-3 py-3">Total / Paid</th>
                  <th className="px-3 py-3">Payment</th>
                  <th className="px-3 py-3">Fulfilment</th>
                  <th className="px-4 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {filteredOrders.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="px-4 py-10 text-center text-muted-foreground">
                      No orders found yet. Share your store URL or QR code to start accepting orders!
                    </td>
                  </tr>
                ) : (
                  filteredOrders.map((o) => {
                    const ref = o.order_number || o.id.slice(0, 8).toUpperCase();
                    const bal = Math.max(0, Number(o.total_minor) - Number(o.amount_paid_minor ?? 0));
                    return (
                      <tr key={o.id} className="hover:bg-muted/20">
                        <td className="px-4 py-3">
                          <p className="font-mono font-bold text-foreground">{ref}</p>
                          <p className="text-[10px] text-muted-foreground">{o.order_items?.length ?? 0} line(s)</p>
                        </td>
                        <td className="px-3 py-3">
                          <p className="font-medium text-foreground">{o.customer_name || 'Guest'}</p>
                          <p className="font-mono text-[10px] text-muted-foreground">{o.customer_phone_e164 || o.customer_email || '—'}</p>
                        </td>
                        <td className="px-3 py-3 capitalize text-muted-foreground">{o.channel.replaceAll('_', ' ')}</td>
                        <td className="px-3 py-3 font-mono">
                          <p className="font-semibold text-foreground">{formatMinor(Number(o.total_minor), o.currency)}</p>
                          {Number(o.amount_paid_minor ?? 0) > 0 && (
                            <p className="text-[10px] text-[#006B5C]">Paid {formatMinor(Number(o.amount_paid_minor), o.currency)}</p>
                          )}
                        </td>
                        <td className="px-3 py-3">
                          <span className={`rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase ${paymentBadgeClass(o.payment_status)}`}>
                            {o.payment_status.replaceAll('_', ' ')}
                          </span>
                        </td>
                        <td className="px-3 py-3">
                          <span className="rounded-full border border-border px-2 py-0.5 text-[10px] font-semibold capitalize">
                            {o.fulfillment_status.replaceAll('_', ' ')}
                          </span>
                        </td>
                        <td className="px-4 py-3">
                          <div className="flex flex-wrap justify-end gap-1.5">
                            {o.fulfillment_status === 'new' && (
                              <button type="button" onClick={() => void handleQuickOrderStatus(o, 'confirmed')} className="rounded bg-[#006B5C] px-2 py-1 font-semibold text-white hover:bg-[#00584B]">
                                Accept
                              </button>
                            )}
                            {['confirmed', 'packed', 'shipped', 'out_for_delivery', 'delivered'].includes(o.fulfillment_status) && (
                              <button type="button" onClick={() => void handleQuickOrderStatus(o, 'completed')} className="rounded border border-[#006B5C] px-2 py-1 font-semibold text-[#006B5C] hover:bg-[#E6F4EE]/50">
                                Complete
                              </button>
                            )}
                            <button type="button" onClick={() => void openOrderDetail(o)} className="rounded border border-border px-2 py-1 font-semibold hover:bg-muted">
                              Manage
                            </button>
                            {bal > 0 && o.fulfillment_status !== 'cancelled' && (
                              <Link
                                href={`/payments?tab=overview&purposeType=order&purposeId=${encodeURIComponent(o.id)}&amount=${encodeURIComponent((bal / 100).toFixed(2))}&currency=${encodeURIComponent(o.currency)}&name=${encodeURIComponent(o.customer_name || ref)}&phone=${encodeURIComponent(o.customer_phone_e164 || '')}&email=${encodeURIComponent(o.customer_email || '')}`}
                                className="rounded border border-[#006B5C]/40 bg-[#E6F4EE]/60 px-2 py-1 font-semibold text-[#00473D] hover:bg-[#E6F4EE]"
                              >
                                Collect
                              </Link>
                            )}
                            {o.payment_status === 'paid' && o.payment_intent_id && (
                              <a
                                href={`/api/payments/receipt/${o.payment_intent_id}?format=pdf`}
                                className="inline-flex items-center gap-1 rounded border border-border px-2 py-1 font-semibold hover:bg-muted"
                              >
                                <FileDown className="h-3 w-3" aria-hidden="true" />
                                PDF
                              </a>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* CREATE / EDIT PRODUCT & SERVICE MODAL */}
      <AdminModal
        open={productModalOpen}
        onClose={() => setProductModalOpen(false)}
        title={editingProduct ? `Edit · ${editingProduct.name}` : `Add ${pType === 'service' ? 'Service' : 'Product'}`}
        subtitle="Configure pricing, images, inventory or duration, linked booking service, and full or advance payment rules."
        size="lg"
        busy={busyKey === 'prod:save'}
      >
        <form onSubmit={(e) => void handleSaveProduct(e)} className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-3">
            <label className="text-xs font-medium sm:col-span-2">
              Name *
              <input required minLength={2} value={pName} onChange={(e) => setPName(e.target.value)} className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm" placeholder="e.g. Premium Gift Box or Hair Spa Session" />
            </label>
            <label className="text-xs font-medium">
              Type
              <select value={pType} onChange={(e) => setPType(e.target.value as ItemType)} className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm">
                <option value="physical">Physical Product</option>
                <option value="digital">Digital Product</option>
                <option value="service">Service</option>
              </select>
            </label>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <label className="text-xs font-medium">
              Category
              <input value={pCategory} onChange={(e) => setPCategory(e.target.value)} className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm" placeholder="e.g. Apparel, Consultation, Wellness" />
            </label>
            {pType === 'physical' ? (
              <label className="text-xs font-medium">
                Fulfillment
                <select value={pFulfill} onChange={(e) => setPFulfill(e.target.value as FulfillmentMode)} className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm">
                  <option value="delivery">Delivery</option>
                  <option value="pickup">Pickup</option>
                </select>
              </label>
            ) : pType === 'service' ? (
              <label className="text-xs font-medium">
                Service Duration (mins)
                <input type="number" min={5} max={1440} value={pDuration} onChange={(e) => setPDuration(e.target.value)} className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm" />
              </label>
            ) : null}
          </div>

          {pType === 'service' && (settings?.bookingServices?.length ?? 0) > 0 && (
            <label className="block text-xs font-medium">
              Link to Booking Service (optional — enables slot booking from storefront!)
              <select value={pBookingSvcId} onChange={(e) => setPBookingSvcId(e.target.value)} className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm">
                <option value="">Standalone purchasable service</option>
                {settings?.bookingServices.map((bs) => (
                  <option key={bs.id} value={bs.id}>{bs.name} ({bs.booking_kind} · {bs.duration_minutes} mins)</option>
                ))}
              </select>
            </label>
          )}

          <label className="block text-xs font-medium">
            Description
            <textarea rows={2} value={pDesc} onChange={(e) => setPDesc(e.target.value)} className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm" placeholder="Key benefits, inclusions, dimensions, or service details..." />
          </label>

          {/* Image Upload or URL */}
          <div className="grid gap-3 sm:grid-cols-3">
            <label className="text-xs font-medium sm:col-span-2">
              Image URL (HTTPS) or Upload
              <input value={pImageUrl} onChange={(e) => setPImageUrl(e.target.value)} placeholder="https://..." className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm" />
            </label>
            <div className="flex items-end">
              <label className="inline-flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-md border border-border bg-muted/40 px-3 py-2 text-xs font-semibold hover:bg-muted">
                {pUploading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ImagePlus className="h-3.5 w-3.5" />}
                {pUploading ? 'Uploading...' : 'Upload PNG/JPG'}
                <input type="file" accept="image/png,image/jpeg,image/webp" className="hidden" onChange={(e) => void handleImageUpload(e.target.files?.[0] ?? null)} />
              </label>
            </div>
          </div>

          {/* Payment Policy */}
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="text-xs font-medium">
              Payment Rule
              <select value={pPayMode} onChange={(e) => setPPayMode(e.target.value as CommercePaymentMode)} className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm">
                <option value="online_full">Full Payment Online</option>
                <option value="deposit_percent">Partial / Advance (%)</option>
                <option value="deposit_fixed">Partial / Advance (Fixed Amount)</option>
                <option value="offline_allowed">Manual UPI / Bank / Cash</option>
                <option value="pay_later">Pay Later / Cash on Delivery</option>
              </select>
            </label>
            {(pPayMode === 'deposit_percent' || pPayMode === 'deposit_fixed') && (
              <label className="text-xs font-medium">
                {pPayMode === 'deposit_percent' ? 'Advance Percentage (1–100%)' : `Advance Amount (${settings?.currency || activeCurrency})`}
                <input type="number" min={1} max={pPayMode === 'deposit_percent' ? 100 : undefined} value={pDepositVal} onChange={(e) => setPDepositVal(e.target.value)} className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm" />
              </label>
            )}
          </div>

          {/* SKU & Variants */}
          <div className="space-y-2 rounded-lg border border-border bg-muted/20 p-3">
            <div className="flex items-center justify-between">
              <p className="text-xs font-bold text-foreground">Pricing &amp; Variants / SKUs</p>
              <button
                type="button"
                onClick={() =>
                  setPVariants((prev) => [
                    ...prev,
                    { sku: '', title: `Option ${prev.length + 1}`, priceMajor: '0', compareAtMajor: '', trackInventory: pType === 'physical', stockQty: '5', isActive: true },
                  ])
                }
                className="inline-flex items-center gap-1 rounded border border-border bg-card px-2 py-1 text-[11px] font-semibold hover:bg-muted"
              >
                <Plus className="h-3 w-3" /> Add Variant
              </button>
            </div>
            {pVariants.map((v, idx) => (
              <div key={idx} className="grid gap-2 rounded-md border border-border bg-card p-2.5 sm:grid-cols-6">
                <input value={v.title} onChange={(e) => setPVariants((prev) => prev.map((x, i) => (i === idx ? { ...x, title: e.target.value } : x)))} placeholder="Variant (Default)" className="rounded border border-border px-2 py-1.5 text-xs sm:col-span-2" />
                <input value={v.sku} onChange={(e) => setPVariants((prev) => prev.map((x, i) => (i === idx ? { ...x, sku: e.target.value.toUpperCase() } : x)))} placeholder="SKU (auto)" className="rounded border border-border px-2 py-1.5 font-mono text-xs" />
                <input type="number" step="0.01" min={0} required value={v.priceMajor} onChange={(e) => setPVariants((prev) => prev.map((x, i) => (i === idx ? { ...x, priceMajor: e.target.value } : x)))} placeholder={`Price (${settings?.currency || activeCurrency})`} className="rounded border border-border px-2 py-1.5 font-mono text-xs" />
                {pType === 'physical' ? (
                  <input type="number" min={0} value={v.stockQty} onChange={(e) => setPVariants((prev) => prev.map((x, i) => (i === idx ? { ...x, stockQty: e.target.value } : x)))} placeholder="Stock" className="rounded border border-border px-2 py-1.5 font-mono text-xs" />
                ) : (
                  <span className="flex items-center text-[10px] text-muted-foreground">No stock cap</span>
                )}
                <div className="flex items-center justify-end gap-1">
                  {pType === 'physical' && (
                    <label className="flex items-center gap-1 text-[10px]">
                      <input type="checkbox" checked={v.trackInventory} onChange={(e) => setPVariants((prev) => prev.map((x, i) => (i === idx ? { ...x, trackInventory: e.target.checked } : x)))} />
                      Track
                    </label>
                  )}
                  {pVariants.length > 1 && (
                    <button type="button" onClick={() => setPVariants((prev) => prev.filter((_, i) => i !== idx))} className="rounded p-1 text-red-600 hover:bg-red-50">
                      <Trash2 className="h-3 w-3" />
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-4 text-xs">
            <label className="flex items-center gap-2"><input type="checkbox" checked={pActive} onChange={(e) => setPActive(e.target.checked)} /> Visible on storefront &amp; WhatsApp</label>
            <label className="flex items-center gap-2"><input type="checkbox" checked={pFeatured} onChange={(e) => setPFeatured(e.target.checked)} /> Feature at top</label>
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setProductModalOpen(false)} className="rounded-lg border border-border px-4 py-2 text-xs font-semibold hover:bg-muted">Cancel</button>
            <button type="submit" disabled={busyKey === 'prod:save'} className="inline-flex items-center gap-1.5 rounded-lg bg-[#006B5C] px-4 py-2 text-xs font-semibold text-white hover:bg-[#00584B] disabled:opacity-60">
              {busyKey === 'prod:save' && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              {editingProduct ? 'Save Changes' : 'Publish Item'}
            </button>
          </div>
        </form>
      </AdminModal>

      {/* DELETE PRODUCT MODAL */}
      <AdminModal
        open={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        title="Delete Catalogue Item?"
        subtitle={`Permanently remove "${deleteTarget?.name ?? ''}" and its SKUs? Past order snapshots remain safe.`}
        role="alertdialog"
        size="sm"
        busy={Boolean(deleteTarget && busyKey === `prod:del:${deleteTarget.id}`)}
      >
        <div className="flex justify-end gap-2 pt-2">
          <button type="button" onClick={() => setDeleteTarget(null)} className="rounded-lg border border-border px-4 py-2 text-xs font-semibold hover:bg-muted">Cancel</button>
          <button type="button" onClick={() => void handleDeleteProduct()} className="rounded-lg bg-red-600 px-4 py-2 text-xs font-semibold text-white hover:bg-red-700">Delete Permanently</button>
        </div>
      </AdminModal>

      {/* STORE SETTINGS MODAL */}
      <AdminModal
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        title="Storefront, Tax, Advance Payment & Policy Settings"
        subtitle="Applies to your public store URL, QR code orders, WhatsApp commerce, and booking cancellation/reschedule windows."
        size="lg"
        busy={busyKey === 'cfg:save'}
      >
        {cfgDraft && (
          <form onSubmit={(e) => void handleSaveSettings(e)} className="space-y-4 text-xs">
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="font-medium">Store Title
                <input value={cfgDraft.storeTitle} onChange={(e) => setCfgDraft({ ...cfgDraft, storeTitle: e.target.value })} placeholder={settings?.tenantName} className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm" />
              </label>
              <label className="font-medium">WhatsApp Ordering Number
                <input value={cfgDraft.whatsappNumber} onChange={(e) => setCfgDraft({ ...cfgDraft, whatsappNumber: e.target.value })} placeholder="+91 98XXXXXXXX" className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm" />
              </label>
            </div>
            <label className="block font-medium">Store Subtitle
              <input value={cfgDraft.storeSubtitle} onChange={(e) => setCfgDraft({ ...cfgDraft, storeSubtitle: e.target.value })} className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm" />
            </label>
            <label className="block font-medium">Order Confirmation Message
              <textarea rows={2} value={cfgDraft.confirmationMessage} onChange={(e) => setCfgDraft({ ...cfgDraft, confirmationMessage: e.target.value })} className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm" />
            </label>
            <div className="grid gap-3 sm:grid-cols-3">
              <label className="font-medium">Tax Rate (% GST)
                <input type="number" step="0.01" min={0} max={50} value={(cfgDraft.taxBps / 100).toString()} onChange={(e) => setCfgDraft({ ...cfgDraft, taxBps: Math.round(Number(e.target.value || '0') * 100) })} className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm" />
              </label>
              <label className="font-medium">Flat Shipping ({settings?.currency || activeCurrency})
                <input type="number" step="0.01" min={0} value={(cfgDraft.shippingFlatMinor / 100).toString()} onChange={(e) => setCfgDraft({ ...cfgDraft, shippingFlatMinor: toMinorUnits(e.target.value || '0', settings?.currency || activeCurrency, currencies) })} className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm" />
              </label>
              <label className="font-medium">Stock Hold TTL (mins)
                <input type="number" min={5} max={1440} value={cfgDraft.inventoryHoldMinutes} onChange={(e) => setCfgDraft({ ...cfgDraft, inventoryHoldMinutes: Math.max(5, Number(e.target.value || '30')) })} className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm" />
              </label>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="font-medium">Cancel Window (hours before slot)
                <input type="number" min={0} max={720} value={cfgDraft.cancelWindowHours} onChange={(e) => setCfgDraft({ ...cfgDraft, cancelWindowHours: Math.max(0, Number(e.target.value || '0')) })} className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm" />
              </label>
              <label className="font-medium">Reschedule Window (hours before slot)
                <input type="number" min={0} max={720} value={cfgDraft.rescheduleWindowHours} onChange={(e) => setCfgDraft({ ...cfgDraft, rescheduleWindowHours: Math.max(0, Number(e.target.value || '0')) })} className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm" />
              </label>
            </div>
            <div className="flex flex-wrap gap-4 pt-1">
              <label className="flex items-center gap-2"><input type="checkbox" checked={cfgDraft.allowProducts} onChange={(e) => setCfgDraft({ ...cfgDraft, allowProducts: e.target.checked })} /> Show Products</label>
              <label className="flex items-center gap-2"><input type="checkbox" checked={cfgDraft.allowServices} onChange={(e) => setCfgDraft({ ...cfgDraft, allowServices: e.target.checked })} /> Show Services</label>
              <label className="flex items-center gap-2"><input type="checkbox" checked={cfgDraft.allowPartialPayment} onChange={(e) => setCfgDraft({ ...cfgDraft, allowPartialPayment: e.target.checked })} /> Allow Partial / Advance</label>
              <label className="flex items-center gap-2"><input type="checkbox" checked={cfgDraft.allowPayLater} onChange={(e) => setCfgDraft({ ...cfgDraft, allowPayLater: e.target.checked })} /> Allow Pay Later / COD</label>
              <label className="flex items-center gap-2"><input type="checkbox" checked={cfgDraft.allowCustomerCancel} onChange={(e) => setCfgDraft({ ...cfgDraft, allowCustomerCancel: e.target.checked })} /> Self-Service Cancel</label>
              <label className="flex items-center gap-2"><input type="checkbox" checked={cfgDraft.allowCustomerReschedule} onChange={(e) => setCfgDraft({ ...cfgDraft, allowCustomerReschedule: e.target.checked })} /> Self-Service Reschedule</label>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setSettingsOpen(false)} className="rounded-lg border border-border px-4 py-2 font-semibold hover:bg-muted">Cancel</button>
              <button type="submit" disabled={busyKey === 'cfg:save'} className="rounded-lg bg-[#006B5C] px-4 py-2 font-semibold text-white hover:bg-[#00584B]">Save Store Settings</button>
            </div>
          </form>
        )}
      </AdminModal>

      {/* ORDER DETAIL & TRACKING MODAL */}
      <AdminModal
        open={Boolean(activeOrder)}
        onClose={() => setActiveOrder(null)}
        title={`Order ${activeOrder?.order_number || activeOrder?.id.slice(0, 8).toUpperCase() || ''}`}
        subtitle={`${activeOrder?.customer_name ?? 'Guest'} · ${activeOrder?.channel ?? ''}`}
        size="lg"
        busy={busyKey === 'ord:update' || busyKey === 'ord:paylink'}
      >
        {activeOrder && (() => {
          const ref = activeOrder.order_number || activeOrder.id.slice(0, 8).toUpperCase();
          const bal = Math.max(0, Number(activeOrder.total_minor) - Number(activeOrder.amount_paid_minor ?? 0));
          const trackUrl = typeof window !== 'undefined' ? `${window.location.origin}/track/${ref}` : `/track/${ref}`;
          return (
            <div className="space-y-4 text-xs">
              <div className="grid gap-3 rounded-lg border border-border bg-muted/20 p-3 sm:grid-cols-2">
                <div>
                  <p className="font-semibold text-foreground">{activeOrder.customer_name || 'Guest'}</p>
                  <p className="font-mono text-muted-foreground">{activeOrder.customer_phone_e164 || 'No phone'}</p>
                  <p className="text-muted-foreground">{activeOrder.customer_email || 'No email'}</p>
                  {activeOrder.shipping_address && <p className="mt-1 text-foreground">{activeOrder.shipping_address}</p>}
                </div>
                <div className="font-mono sm:text-right">
                  <p>Total: <strong>{formatMinor(Number(activeOrder.total_minor), activeOrder.currency)}</strong></p>
                  <p className="text-[#006B5C]">Paid: {formatMinor(Number(activeOrder.amount_paid_minor ?? 0), activeOrder.currency)}</p>
                  <p>Balance: <strong>{formatMinor(bal, activeOrder.currency)}</strong></p>
                  <span className={`mt-1 inline-flex rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase ${paymentBadgeClass(activeOrder.payment_status)}`}>{activeOrder.payment_status}</span>
                </div>
              </div>

              <div className="rounded-lg border border-border p-3">
                <p className="mb-2 font-bold text-foreground">Items Snapshot</p>
                <ul className="divide-y divide-border">
                  {(activeOrder.order_items ?? []).map((it) => (
                    <li key={it.id} className="flex justify-between py-1.5">
                      <span>{it.name_snapshot} <span className="font-mono text-muted-foreground">({it.sku_snapshot}) ×{it.quantity}</span></span>
                      <span className="font-mono font-semibold">{formatMinor(Number(it.line_total_minor), activeOrder.currency)}</span>
                    </li>
                  ))}
                </ul>
              </div>

              <div className="grid gap-3 sm:grid-cols-3">
                <label className="font-medium">Customer Name
                  <input value={oCustName} onChange={(e) => setOCustName(e.target.value)} className="mt-1 w-full rounded border border-border bg-background px-2.5 py-1.5 text-xs" />
                </label>
                <label className="font-medium">Phone / WhatsApp
                  <input value={oCustPhone} onChange={(e) => setOCustPhone(e.target.value)} className="mt-1 w-full rounded border border-border bg-background px-2.5 py-1.5 text-xs" />
                </label>
                <label className="font-medium">Email
                  <input type="email" value={oCustEmail} onChange={(e) => setOCustEmail(e.target.value)} className="mt-1 w-full rounded border border-border bg-background px-2.5 py-1.5 text-xs" />
                </label>
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="font-medium">Shipping Address
                  <input value={oShipAddr} onChange={(e) => setOShipAddr(e.target.value)} className="mt-1 w-full rounded border border-border bg-background px-2.5 py-1.5 text-xs" />
                </label>
                <label className="font-medium">Internal / Order Notes
                  <input value={oNotes} onChange={(e) => setONotes(e.target.value)} className="mt-1 w-full rounded border border-border bg-background px-2.5 py-1.5 text-xs" />
                </label>
              </div>

              <div className="grid gap-3 sm:grid-cols-3">
                <label className="font-medium">Fulfilment Status
                  <select value={oNextStatus} onChange={(e) => setONextStatus(e.target.value as FulfillmentStatus)} className="mt-1 w-full rounded border border-border bg-background px-2.5 py-1.5 text-xs">
                    {FULFILLMENT_OPTIONS.map((st) => <option key={st} value={st}>{st.replaceAll('_', ' ')}</option>)}
                  </select>
                </label>
                <label className="font-medium">Courier / Tracking Code
                  <input value={oTrackCode} onChange={(e) => setOTrackCode(e.target.value)} className="mt-1 w-full rounded border border-border bg-background px-2.5 py-1.5 text-xs" placeholder="e.g. AWB123456" />
                </label>
                <label className="font-medium">Tracking URL
                  <input value={oTrackUrl} onChange={(e) => setOTrackUrl(e.target.value)} className="mt-1 w-full rounded border border-border bg-background px-2.5 py-1.5 text-xs" placeholder="https://..." />
                </label>
              </div>

              {bal > 0 && activeOrder.fulfillment_status !== 'cancelled' && (
                <div className="space-y-2 rounded-lg border border-[#009F88]/30 bg-[#E6F4EE]/40 p-3">
                  <p className="font-bold text-[#00473D]">Manual Payment Verification (UPI / Bank / Cash)</p>
                  <div className="flex flex-wrap gap-2">
                    <input value={oOfflineRef} onChange={(e) => setOOfflineRef(e.target.value)} placeholder="UTR / Bank / Cash receipt reference..." className="min-w-[200px] flex-1 rounded border border-border bg-white px-2.5 py-1.5 text-xs text-[#101828]" />
                    <button type="button" onClick={() => void handleUpdateOrder({ markOfflinePaid: true })} className="rounded-lg bg-[#006B5C] px-3 py-1.5 font-semibold text-white hover:bg-[#00584B]">
                      Verify &amp; Mark Paid ({formatMinor(bal, activeOrder.currency)})
                    </button>
                  </div>
                </div>
              )}

              <label className="flex items-center gap-2">
                <input type="checkbox" checked={oNotify} onChange={(e) => setONotify(e.target.checked)} />
                Send Email &amp; WhatsApp status update to customer
              </label>

              <div className="flex flex-wrap gap-2">
                <button type="button" onClick={() => void handleUpdateOrder()} className="rounded-lg bg-[#006B5C] px-3.5 py-2 font-semibold text-white hover:bg-[#00584B]">Save Update</button>
                {activeOrder.fulfillment_status !== 'cancelled' && activeOrder.fulfillment_status !== 'completed' && (
                  <button type="button" onClick={() => void handleUpdateOrder({ forceStatus: 'cancelled' })} className="rounded-lg border border-red-300 px-3 py-2 font-semibold text-red-700 hover:bg-red-50">Reject / Cancel</button>
                )}
                {bal > 0 && activeOrder.fulfillment_status !== 'cancelled' && (
                  <button type="button" onClick={() => void handleUpdateOrder({ generatePaymentLink: true })} className="rounded-lg border border-[#006B5C] px-3.5 py-2 font-semibold text-[#006B5C] hover:bg-[#E6F4EE]/50">Generate &amp; Copy Pay Link</button>
                )}
                <button type="button" onClick={() => void navigator.clipboard.writeText(trackUrl)} className="inline-flex items-center gap-1 rounded-lg border border-border px-3 py-2 font-semibold hover:bg-muted">
                  <Copy className="h-3 w-3" /> Copy Tracker URL
                </button>
                <a href={`/track/${ref}`} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 rounded-lg border border-border px-3 py-2 font-semibold hover:bg-muted">
                  <ExternalLink className="h-3 w-3" /> Open Tracker
                </a>
                {activeOrder.customer_phone_e164 && (
                  <a href={buildWhatsAppShareUrl({ phone: activeOrder.customer_phone_e164, message: `Order *${ref}* update: Status *${activeOrder.fulfillment_status.toUpperCase()}*, Payment *${activeOrder.payment_status.toUpperCase()}*. Track here: ${trackUrl}` })} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 rounded-lg border border-[#006B5C]/40 px-3 py-2 font-semibold text-[#00473D] hover:bg-[#E6F4EE]/50">
                    <MessageCircle className="h-3 w-3" /> WhatsApp Customer
                  </a>
                )}
                {activeOrder.payment_status === 'paid' && activeOrder.payment_intent_id && (
                  <a href={`/api/payments/receipt/${activeOrder.payment_intent_id}?format=pdf`} className="inline-flex items-center gap-1 rounded-lg border border-border px-3 py-2 font-semibold hover:bg-muted">
                    <FileDown className="h-3 w-3" /> Receipt PDF
                  </a>
                )}
                {activeOrder.payment_status !== 'paid' && activeOrder.payment_status !== 'partial' && (
                  <button type="button" onClick={() => setDeleteOrderTarget(activeOrder)} className="inline-flex items-center gap-1 rounded-lg border border-red-300/60 px-3 py-2 font-semibold text-red-700 hover:bg-red-50">
                    <Trash2 className="h-3 w-3" /> Delete
                  </button>
                )}
              </div>

              {(activeOrder.events?.length ?? 0) > 0 && (
                <div className="rounded-lg border border-border p-3">
                  <p className="mb-1.5 font-bold text-foreground">Activity &amp; Notification History</p>
                  <ul className="space-y-1 text-[11px] text-muted-foreground">
                    {activeOrder.events?.map((ev) => (
                      <li key={ev.id}><span className="font-mono font-semibold text-foreground">{ev.event_type}</span> — {ev.note ?? ev.to_status ?? ''}</li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          );
        })()}
      </AdminModal>

      {/* DELETE ORDER CONFIRMATION MODAL */}
      <AdminModal
        open={Boolean(deleteOrderTarget)}
        onClose={() => setDeleteOrderTarget(null)}
        title="Delete Order?"
        subtitle={`Permanently delete ${deleteOrderTarget?.order_number ?? 'this order'} and release any reserved stock?`}
        role="alertdialog"
        size="sm"
        busy={Boolean(deleteOrderTarget && busyKey === `ord:del:${deleteOrderTarget.id}`)}
      >
        <div className="flex justify-end gap-2 pt-2">
          <button type="button" onClick={() => setDeleteOrderTarget(null)} className="rounded-lg border border-border px-4 py-2 text-xs font-semibold hover:bg-muted">Cancel</button>
          <button type="button" onClick={() => void handleDeleteOrder()} className="rounded-lg bg-red-600 px-4 py-2 text-xs font-semibold text-white hover:bg-red-700">Delete Order</button>
        </div>
      </AdminModal>

      {/* CREATE MANUAL ORDER MODAL */}
      <AdminModal open={createOrderOpen} onClose={() => setCreateOrderOpen(false)} title="Create Manual Order" subtitle="Prices & inventory are strictly recomputed and reserved atomically on the server." size="md" busy={busyKey === 'ord:create'}>
        <form onSubmit={(e) => void handleCreateManualOrder(e)} className="space-y-3 text-xs">
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="font-medium">Customer Name *<input required value={coName} onChange={(e) => setCoName(e.target.value)} className="mt-1 w-full rounded border border-border bg-background px-2.5 py-2 text-sm" /></label>
            <label className="font-medium">Phone / WhatsApp<input value={coPhone} onChange={(e) => setCoPhone(e.target.value)} placeholder="+91..." className="mt-1 w-full rounded border border-border bg-background px-2.5 py-2 text-sm" /></label>
          </div>
          <label className="block font-medium">Email<input type="email" value={coEmail} onChange={(e) => setCoEmail(e.target.value)} className="mt-1 w-full rounded border border-border bg-background px-2.5 py-2 text-sm" /></label>
          <div className="grid gap-3 sm:grid-cols-3">
            <label className="font-medium sm:col-span-2">Item / SKU *
              <select required value={coSku} onChange={(e) => setCoSku(e.target.value)} className="mt-1 w-full rounded border border-border bg-background px-2.5 py-2 text-sm">
                {allSkus.map((s) => <option key={s.sku} value={s.sku}>{s.label} — {formatMinor(s.priceMinor, s.currency)}</option>)}
              </select>
            </label>
            <label className="font-medium">Qty *<input type="number" min={1} max={1000} required value={coQty} onChange={(e) => setCoQty(e.target.value)} className="mt-1 w-full rounded border border-border bg-background px-2.5 py-2 text-sm" /></label>
          </div>
          <label className="block font-medium">Shipping Address (optional)<input value={coAddr} onChange={(e) => setCoAddr(e.target.value)} className="mt-1 w-full rounded border border-border bg-background px-2.5 py-2 text-sm" /></label>
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setCreateOrderOpen(false)} className="rounded-lg border border-border px-4 py-2 font-semibold hover:bg-muted">Cancel</button>
            <button type="submit" disabled={busyKey === 'ord:create'} className="rounded-lg bg-[#006B5C] px-4 py-2 font-semibold text-white hover:bg-[#00584B]">Create &amp; Reserve Stock</button>
          </div>
        </form>
      </AdminModal>
    </div>
  );
}
