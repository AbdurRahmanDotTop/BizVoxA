'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import {
  CalendarCheck,
  CheckCircle2,
  Clock,
  ExternalLink,
  Loader2,
  MessageCircle,
  Minus,
  Package,
  Plus,
  Search,
  ShoppingCart,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { useRef } from 'react';
import { BizVoxaLogo } from '@/components/bizvoxa/bizvoxa-logo';
import { PaymentMethodDetails } from '@/components/bizvoxa/payment-method-details';
import { launchGatewayCheckout } from '@/components/bizvoxa/gateway-checkout-launcher';
import { AdminModal } from '@/components/bizvoxa/super-admin/admin-ui';
import { useGlobalConfig } from '@/components/bizvoxa/global-config-provider';
import { buildWhatsAppShareUrl } from '@/lib/booking/share';
import type { CommerceConfig, CommercePaymentMode, ItemType } from '@/lib/commerce/store-config';
import type { PaymentProvider } from '@/lib/payments/adapter';

interface StoreVariant {
  id: string;
  sku: string;
  title: string;
  price_minor: number;
  compare_at_price_minor?: number | null;
  currency: string;
  track_inventory: boolean;
  stock_qty: number;
}

interface StoreItem {
  id: string;
  name: string;
  description: string;
  item_type: ItemType;
  category: string;
  fulfillment_mode: string;
  image_url: string | null;
  service_duration_minutes: number | null;
  booking_service_id: string | null;
  payment_mode: CommercePaymentMode;
  deposit_value: number;
  is_featured: boolean;
  variants: StoreVariant[];
}

interface BookingServiceItem {
  id: string;
  name: string;
  description: string;
  booking_kind: string;
  price_minor: number;
  currency: string;
  duration_minutes: number;
}

interface PaymentOption {
  connectionId: string;
  provider: PaymentProvider;
  label: string;
  environment: 'sandbox' | 'live';
  isOffline: boolean;
  publicConfig: Record<string, unknown>;
}

interface ShopData {
  found: boolean;
  tenant: { id: string; name: string; slug: string };
  currency: string;
  whatsappNumber: string;
  bookingUrl: string;
  config: CommerceConfig;
  items: StoreItem[];
  bookingServices: BookingServiceItem[];
  paymentOptions: PaymentOption[];
}

interface CartLine {
  sku: string;
  name: string;
  priceMinor: number;
  currency: string;
  qty: number;
  maxStock: number | null;
  needsAddress: boolean;
}

export function PublicShopClient({ slug }: { slug: string }) {
  const { formatMinor } = useGlobalConfig();
  const [data, setData] = useState<ShopData | null>(null);
  const [loading, setLoading] = useState(true);
  const [notFound, setNotFound] = useState(false);

  const [filterType, setFilterType] = useState<'all' | 'physical' | 'digital' | 'service'>('all');
  const [query, setQuery] = useState('');
  const [cart, setCart] = useState<CartLine[]>([]);
  const [cartOpen, setCartOpen] = useState(false);

  // Checkout state
  const [custName, setCustName] = useState('');
  const [custPhone, setCustPhone] = useState('');
  const [custEmail, setCustEmail] = useState('');
  const [custAddress, setCustAddress] = useState('');
  const [custNotes, setCustNotes] = useState('');
  const [payChoice, setPayChoice] = useState<'gateway' | 'pay_later'>('gateway');
  const [selectedConnId, setSelectedConnId] = useState('');
  const [utrRef, setUtrRef] = useState('');
  const [custCompany, setCustCompany] = useState('');
  const [lookupState, setLookupState] = useState<'idle' | 'loading' | 'found' | 'not_found'>('idle');
  const lastLookupRef = useRef('');
  const [channelFromUrl, setChannelFromUrl] = useState<'store_url' | 'qr_code'>('store_url');

  // Track Orders by Phone + Email/Ref modal
  const [trackOpen, setTrackOpen] = useState(false);
  const [trackPhone, setTrackPhone] = useState('');
  const [trackVerify, setTrackVerify] = useState('');
  const [trackBusy, setTrackBusy] = useState(false);
  const [trackErr, setTrackErr] = useState<string | null>(null);
  const [trackResults, setTrackResults] = useState<{
    orders: Array<{ id: string; ref: string; status: string; paymentStatus: string; totalMinor: number; amountPaidMinor: number; currency: string; createdAt: string; items: Array<{ name_snapshot: string; quantity: number }>; trackUrl: string }>;
    bookings: Array<{ id: string; ref: string; status: string; serviceName: string; bookingKind: string; startsAt: string; priceMinor: number; currency: string; trackUrl: string }>;
  } | null>(null);

  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [confirmed, setConfirmed] = useState<{
    orderNumber: string;
    totalMinor: number;
    amountPayableNowMinor: number;
    currency: string;
    trackingUrl: string;
    checkoutUrl: string | null;
    offlineOption: PaymentOption | null;
  } | null>(null);

  useEffect(() => {
    if (typeof window !== 'undefined') {
      const ch = new URLSearchParams(window.location.search).get('channel');
      if (ch === 'qr_code') setChannelFromUrl('qr_code');
    }
    let cancelled = false;
    fetch(`/api/public/shop/${encodeURIComponent(slug)}`, { cache: 'no-store' })
      .then(async (r) => {
        if (r.status === 404) {
          if (!cancelled) setNotFound(true);
          return;
        }
        const json = (await r.json()) as ShopData;
        if (!cancelled) {
          setData(json);
          if (json.paymentOptions?.length > 0) setSelectedConnId(json.paymentOptions[0].connectionId);
          else if (json.config?.allowPayLater) setPayChoice('pay_later');
        }
      })
      .catch(() => {
        if (!cancelled) setNotFound(true);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => { cancelled = true; };
  }, [slug]);

  useEffect(() => {
    const digits = custPhone.replace(/\D/g, '');
    if (digits.length < 10) {
      lastLookupRef.current = '';
      setLookupState('idle');
      return;
    }
    if (digits === lastLookupRef.current) return;
    let cancelled = false;
    const timer = setTimeout(async () => {
      setLookupState('loading');
      try {
        const res = await fetch(`/api/public/book/${encodeURIComponent(slug)}/contact-lookup?phone=${encodeURIComponent(custPhone.trim())}`, { cache: 'no-store' });
        if (cancelled) return;
        lastLookupRef.current = digits;
        if (!res.ok) { setLookupState('idle'); return; }
        const body = (await res.json()) as { found?: boolean; contact?: { name?: string; email?: string; company?: string } };
        if (body.found && body.contact) {
          if (body.contact.name) setCustName((prev) => prev || body.contact!.name!);
          if (body.contact.email) setCustEmail((prev) => prev || body.contact!.email!);
          if (body.contact.company) setCustCompany((prev) => prev || body.contact!.company!);
          setLookupState('found');
        } else {
          setLookupState('not_found');
        }
      } catch {
        if (!cancelled) setLookupState('idle');
      }
    }, 350);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [custPhone, slug]);

  async function handleLookupOrders(e: React.FormEvent) {
    e.preventDefault();
    setTrackBusy(true);
    setTrackErr(null);
    setTrackResults(null);
    try {
      const res = await fetch('/api/public/track/lookup', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ slug, phone: trackPhone.trim(), verification: trackVerify.trim() }),
      });
      const body = (await res.json().catch(() => ({}))) as {
        error?: string;
        orders?: NonNullable<typeof trackResults>['orders'];
        bookings?: NonNullable<typeof trackResults>['bookings'];
      };
      if (!res.ok) {
        setTrackErr(body.error ?? 'Could not retrieve orders.');
        return;
      }
      setTrackResults({ orders: body.orders ?? [], bookings: body.bookings ?? [] });
    } catch {
      setTrackErr('Network error checking orders. Please retry.');
    } finally {
      setTrackBusy(false);
    }
  }

  const filteredItems = useMemo(() => {
    if (!data) return [];
    const q = query.trim().toLowerCase();
    return data.items.filter((it) => {
      if (filterType !== 'all' && it.item_type !== filterType) return false;
      if (!q) return true;
      return it.name.toLowerCase().includes(q) || (it.category ?? '').toLowerCase().includes(q) || (it.description ?? '').toLowerCase().includes(q);
    });
  }, [data, filterType, query]);

  const cartSubtotal = useMemo(() => cart.reduce((acc, c) => acc + c.priceMinor * c.qty, 0), [cart]);
  const cartNeedsAddress = useMemo(() => cart.some((c) => c.needsAddress), [cart]);
  const cartCount = useMemo(() => cart.reduce((acc, c) => acc + c.qty, 0), [cart]);
  const activePayOpt = data?.paymentOptions.find((p) => p.connectionId === selectedConnId) ?? null;

  function addToCart(item: StoreItem, variant: StoreVariant) {
    setCart((prev) => {
      const existing = prev.find((c) => c.sku === variant.sku);
      const maxStock = variant.track_inventory ? variant.stock_qty : null;
      if (existing) {
        const nextQty = maxStock !== null ? Math.min(maxStock, existing.qty + 1) : existing.qty + 1;
        return prev.map((c) => (c.sku === variant.sku ? { ...c, qty: nextQty } : c));
      }
      if (maxStock !== null && maxStock <= 0) return prev;
      return [
        ...prev,
        {
          sku: variant.sku,
          name: variant.title === 'Default' ? item.name : `${item.name} (${variant.title})`,
          priceMinor: Number(variant.price_minor),
          currency: variant.currency,
          qty: 1,
          maxStock,
          needsAddress: item.item_type === 'physical' && item.fulfillment_mode === 'delivery',
        },
      ];
    });
  }

  async function handleCheckout(e: React.FormEvent) {
    e.preventDefault();
    if (!data || cart.length === 0) return;
    setSubmitting(true);
    setErrorMsg(null);
    try {
      const res = await fetch(`/api/public/shop/${encodeURIComponent(slug)}/order`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          customerName: custName.trim(),
          customerPhone: custPhone.trim(),
          customerEmail: custEmail.trim() || undefined,
          shippingAddress: cartNeedsAddress ? custAddress.trim() : undefined,
          notes: custNotes.trim() || undefined,
          channel: channelFromUrl,
          paymentModeChoice: payChoice,
          connectionId: payChoice === 'gateway' && selectedConnId ? selectedConnId : undefined,
          offlineReferenceNote: activePayOpt?.isOffline && utrRef.trim() ? utrRef.trim() : undefined,
          items: cart.map((c) => ({ sku: c.sku, quantity: c.qty, clientClaimedPriceMinor: c.priceMinor })),
        }),
      });
      const body = (await res.json().catch(() => ({}))) as {
        error?: string;
        order?: { order_number: string; total_minor: number; amount_payable_now_minor: number; currency: string; tracking_url: string };
        checkout?: { checkoutMode?: 'redirect' | 'razorpay_modal' | 'payu_form' | 'manual' | null; checkoutUrl?: string | null; gatewayPayloadMeta?: Record<string, unknown> | null } | null;
      };
      if (!res.ok || !body.order) {
        setErrorMsg(body.error ?? 'Could not place order. Please review your cart and retry.');
        return;
      }

      setCart([]);
      setCartOpen(false);
      setConfirmed({
        orderNumber: body.order.order_number,
        totalMinor: Number(body.order.total_minor),
        amountPayableNowMinor: Number(body.order.amount_payable_now_minor),
        currency: body.order.currency,
        trackingUrl: body.order.tracking_url,
        checkoutUrl: body.checkout?.checkoutUrl ?? null,
        offlineOption: body.checkout?.checkoutMode === 'manual' ? activePayOpt : null,
      });

      if (body.checkout?.checkoutMode && body.checkout.checkoutMode !== 'manual') {
        await launchGatewayCheckout({
          checkoutMode: body.checkout.checkoutMode,
          checkoutUrl: body.checkout.checkoutUrl ?? null,
          gatewayPayloadMeta: body.checkout.gatewayPayloadMeta ?? null,
          onCancelled: (m) => setErrorMsg(m),
          onError: (m) => setErrorMsg(m),
        });
      }
    } catch {
      setErrorMsg('Network error placing order. Please try again.');
    } finally {
      setSubmitting(false);
    }
  }

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#F7F9FC] p-6">
        <Loader2 className="h-6 w-6 animate-spin text-[#006B5C]" aria-label="Loading storefront" />
      </div>
    );
  }

  if (notFound || !data) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center bg-[#F7F9FC] p-6 text-center">
        <BizVoxaLogo variant="full" className="h-8" />
        <h1 className="mt-6 text-xl font-bold text-[#101828]">Storefront Not Found</h1>
        <p className="mt-2 max-w-sm text-sm text-[#475467]">This business store link may be inactive or incorrect.</p>
        <Link href="/" className="mt-5 rounded-lg bg-[#006B5C] px-4 py-2 text-sm font-semibold text-white">Go to Homepage</Link>
      </div>
    );
  }

  const displayTitle = data.config.storeTitle || data.tenant.name;
  const waHref = data.whatsappNumber ? buildWhatsAppShareUrl({ phone: data.whatsappNumber, message: 'SHOP' }) : '';

  return (
    <div className="min-h-screen bg-[#F7F9FC] text-[#101828]">
      {/* Sticky Header */}
      <header className="sticky top-0 z-20 border-b border-[#E4E9F0] bg-white/95 backdrop-blur">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-3">
          <div className="flex items-center gap-3 min-w-0">
            <BizVoxaLogo variant="icon" className="h-8 w-8 shrink-0" />
            <div className="min-w-0">
              <h1 className="truncate text-base font-extrabold text-[#101828]">{displayTitle}</h1>
              <p className="truncate text-[11px] text-[#475467]">{data.config.storeSubtitle || 'Official Catalogue, Orders & Bookings'}</p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setTrackPhone(custPhone);
                setTrackVerify(custEmail);
                setTrackErr(null);
                setTrackOpen(true);
              }}
              className="inline-flex items-center gap-1 rounded-lg border border-[#E4E9F0] bg-white px-3 py-1.5 text-xs font-semibold text-[#101828] hover:bg-[#F7F9FC]"
            >
              <Search className="h-3.5 w-3.5 text-[#006B5C]" aria-hidden="true" />
              Track Orders
            </button>
            {data.bookingServices.length > 0 && (
              <Link href={`/book/${slug}`} className="inline-flex items-center gap-1 rounded-lg border border-[#E4E9F0] bg-white px-3 py-1.5 text-xs font-semibold text-[#101828] hover:bg-[#F7F9FC]">
                <CalendarCheck className="h-3.5 w-3.5 text-[#006B5C]" aria-hidden="true" />
                Book Slot
              </Link>
            )}
            {waHref && (
              <a href={waHref} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 rounded-lg border border-[#006B5C]/40 bg-[#E6F4EE]/60 px-3 py-1.5 text-xs font-semibold text-[#00473D]">
                <MessageCircle className="h-3.5 w-3.5" aria-hidden="true" />
                WhatsApp
              </a>
            )}
            <button
              type="button"
              onClick={() => setCartOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#006B5C] px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-[#00584B]"
            >
              <ShoppingCart className="h-3.5 w-3.5" aria-hidden="true" />
              Cart ({cartCount})
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-6xl space-y-8 px-4 py-6 sm:py-8">
        {/* Search & Filter */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap gap-1.5">
            {([['all', 'All'], ['physical', 'Products'], ['digital', 'Digital'], ['service', 'Services']] as const).map(([k, lbl]) => (
              <button
                key={k}
                type="button"
                onClick={() => setFilterType(k)}
                className={`rounded-full px-3.5 py-1.5 text-xs font-semibold ${filterType === k ? 'bg-[#101828] text-white' : 'border border-[#E4E9F0] bg-white text-[#475467] hover:bg-[#F1F5F9]'}`}
              >
                {lbl}
              </button>
            ))}
          </div>
          <div className="relative w-full sm:w-64">
            <Search className="pointer-events-none absolute left-3 top-2.5 h-3.5 w-3.5 text-[#667085]" aria-hidden="true" />
            <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search catalogue..." className="w-full rounded-lg border border-[#E4E9F0] bg-white py-2 pl-9 pr-3 text-xs text-[#101828]" />
          </div>
        </div>

        {/* Catalogue Grid */}
        {filteredItems.length === 0 ? (
          <div className="rounded-xl border border-[#E4E9F0] bg-white p-10 text-center text-sm text-[#475467]">
            No items available right now. Check back soon or contact {data.tenant.name} on WhatsApp.
          </div>
        ) : (
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {filteredItems.map((item) => {
              const v0 = item.variants[0];
              const outOfStock = v0.track_inventory && v0.stock_qty <= 0;
              return (
                <article key={item.id} className="flex flex-col overflow-hidden rounded-xl border border-[#E4E9F0] bg-white shadow-xs">
                  {item.image_url ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={item.image_url} alt={item.name} className="h-48 w-full object-cover" />
                  ) : (
                    <div className="flex h-36 w-full items-center justify-center bg-[#F1F5F9] text-[#98A2B3]">
                      <Package className="h-10 w-10" aria-hidden="true" />
                    </div>
                  )}
                  <div className="flex flex-1 flex-col p-4">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <p className="text-[10px] font-semibold uppercase tracking-wide text-[#006B5C]">{item.category || item.item_type}</p>
                        <h2 className="mt-0.5 text-sm font-bold text-[#101828]">{item.name}</h2>
                      </div>
                      {item.item_type === 'service' && (
                        <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[#EEF3FF] px-2 py-0.5 text-[10px] font-semibold text-[#1D4ED8]">
                          <Clock className="h-3 w-3" aria-hidden="true" />
                          {item.service_duration_minutes ?? 30}m
                        </span>
                      )}
                    </div>
                    {item.description && <p className="mt-1.5 line-clamp-2 text-xs text-[#475467]">{item.description}</p>}
                    <div className="mt-auto pt-4">
                      <div className="flex items-baseline gap-2">
                        <span className="font-mono text-base font-extrabold text-[#101828]">{formatMinor(Number(v0.price_minor), v0.currency)}</span>
                        {v0.compare_at_price_minor && Number(v0.compare_at_price_minor) > Number(v0.price_minor) && (
                          <span className="font-mono text-xs text-[#98A2B3] line-through">{formatMinor(Number(v0.compare_at_price_minor), v0.currency)}</span>
                        )}
                      </div>
                      {(item.payment_mode === 'deposit_percent' || item.payment_mode === 'deposit_fixed') && (
                        <p className="mt-0.5 text-[10px] font-semibold text-[#1D4ED8]">
                          Advance available ({item.payment_mode === 'deposit_percent' ? `${item.deposit_value}%` : formatMinor(item.deposit_value, v0.currency)} now)
                        </p>
                      )}
                      <div className="mt-3 flex flex-wrap gap-2">
                        {item.booking_service_id ? (
                          <Link href={`/book/${slug}`} className="inline-flex flex-1 items-center justify-center gap-1 rounded-lg bg-[#006B5C] px-3 py-2 text-xs font-semibold text-white hover:bg-[#00584B]">
                            <CalendarCheck className="h-3.5 w-3.5" aria-hidden="true" />
                            Book Appointment
                          </Link>
                        ) : (
                          <button
                            type="button"
                            disabled={outOfStock}
                            onClick={() => addToCart(item, v0)}
                            className="inline-flex flex-1 items-center justify-center gap-1 rounded-lg bg-[#006B5C] px-3 py-2 text-xs font-semibold text-white hover:bg-[#00584B] disabled:bg-[#E4E9F0] disabled:text-[#667085]"
                          >
                            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                            {outOfStock ? 'Out of Stock' : 'Add to Cart'}
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        )}

        {/* Direct Bookable Appointments & Meetings */}
        {data.bookingServices.length > 0 && (
          <section className="space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-extrabold text-[#101828]">Appointments &amp; Meetings</h2>
              <Link href={`/book/${slug}`} className="text-xs font-semibold text-[#006B5C] hover:underline">Open Full Calendar →</Link>
            </div>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {data.bookingServices.map((bs) => (
                <div key={bs.id} className="rounded-xl border border-[#E4E9F0] bg-white p-4">
                  <span className="text-[10px] font-semibold uppercase text-[#4F7DFF]">{bs.booking_kind}</span>
                  <h3 className="mt-1 text-sm font-bold text-[#101828]">{bs.name}</h3>
                  <p className="mt-1 font-mono text-xs text-[#475467]">
                    {bs.duration_minutes} mins · {Number(bs.price_minor) === 0 ? 'Free' : formatMinor(Number(bs.price_minor), bs.currency)}
                  </p>
                  <Link href={`/book/${slug}`} className="mt-3 inline-flex rounded-lg border border-[#006B5C] px-3 py-1.5 text-xs font-semibold text-[#006B5C] hover:bg-[#E6F4EE]/60">
                    Check Slots &amp; Book
                  </Link>
                </div>
              ))}
            </div>
          </section>
        )}
      </main>

      {/* Cart & Checkout Modal — Submit footer pinned so Place Order is ALWAYS reachable! */}
      <AdminModal
        open={cartOpen}
        onClose={() => setCartOpen(false)}
        title={`Checkout · ${cartCount} item(s)`}
        subtitle="Totals, tax, shipping & advance amounts are verified securely on the server."
        size="lg"
        busy={submitting}
        footer={
          cart.length > 0 ? (
            <>
              <button
                type="button"
                disabled={submitting}
                onClick={() => setCartOpen(false)}
                className="w-full rounded-lg border border-border px-4 py-2 text-xs font-semibold hover:bg-muted sm:w-auto"
              >
                Cancel
              </button>
              <button
                type="submit"
                form="shop-checkout-form"
                disabled={submitting}
                className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-[#006B5C] px-5 py-2.5 text-xs font-semibold text-white hover:bg-[#00584B] disabled:opacity-60 sm:w-auto"
              >
                {submitting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                {submitting ? 'Placing Order...' : `Place Order (${formatMinor(cartSubtotal, cart[0]?.currency || data.currency)})`}
              </button>
            </>
          ) : undefined
        }
      >
        {cart.length === 0 ? (
          <p className="py-6 text-center text-sm text-muted-foreground">Your cart is empty.</p>
        ) : (
          <form id="shop-checkout-form" onSubmit={(e) => void handleCheckout(e)} className="space-y-4 text-xs">
            <ul className="divide-y divide-border rounded-lg border border-border">
              {cart.map((c) => (
                <li key={c.sku} className="flex flex-wrap items-center justify-between gap-2 p-3">
                  <div>
                    <p className="font-semibold text-foreground">{c.name}</p>
                    <p className="font-mono text-[10px] text-muted-foreground">{formatMinor(c.priceMinor, c.currency)} each</p>
                  </div>
                  <div className="flex items-center gap-2">
                    <button type="button" aria-label="Decrease quantity" onClick={() => setCart((p) => p.map((x) => (x.sku === c.sku ? { ...x, qty: Math.max(1, x.qty - 1) } : x)))} className="rounded border border-border p-1"><Minus className="h-3 w-3" /></button>
                    <span className="w-6 text-center font-mono font-bold">{c.qty}</span>
                    <button type="button" aria-label="Increase quantity" onClick={() => setCart((p) => p.map((x) => (x.sku === c.sku ? { ...x, qty: x.maxStock !== null ? Math.min(x.maxStock, x.qty + 1) : x.qty + 1 } : x)))} className="rounded border border-border p-1"><Plus className="h-3 w-3" /></button>
                    <button type="button" aria-label="Remove item" onClick={() => setCart((p) => p.filter((x) => x.sku !== c.sku))} className="rounded p-1 text-red-600"><Trash2 className="h-3.5 w-3.5" /></button>
                  </div>
                </li>
              ))}
            </ul>
            <p className="text-right font-mono text-sm font-bold">Subtotal: {formatMinor(cartSubtotal, cart[0]?.currency || data.currency)}</p>

            {errorMsg && <div role="alert" className="rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-red-800">{errorMsg}</div>}

            {/* Phone-first autofill for returning customers */}
            <div className="space-y-1">
              <label className="block font-medium">WhatsApp / Contact Number *
                <input required minLength={7} type="tel" value={custPhone} onChange={(e) => setCustPhone(e.target.value)} placeholder="+91 98XXXXXXXX" className="mt-1 w-full rounded border border-border bg-background px-3 py-2 text-sm" />
              </label>
              {lookupState === 'loading' && (
                <p className="inline-flex items-center gap-1 text-[11px] text-muted-foreground"><Loader2 className="h-3 w-3 animate-spin" /> Checking saved customer details...</p>
              )}
              {lookupState === 'found' && (
                <p className="inline-flex items-center gap-1 rounded bg-[#E6F4EE] px-2 py-1 text-[11px] font-medium text-[#00473D]">
                  <Sparkles className="h-3 w-3 shrink-0" /> Welcome back! Existing details autofilled — edit any field below if needed.
                </p>
              )}
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <label className="font-medium">Full Name *<input required minLength={2} value={custName} onChange={(e) => setCustName(e.target.value)} className="mt-1 w-full rounded border border-border bg-background px-3 py-2 text-sm" /></label>
              <label className="font-medium">Email Address (for receipt &amp; tracking)<input type="email" value={custEmail} onChange={(e) => setCustEmail(e.target.value)} className="mt-1 w-full rounded border border-border bg-background px-3 py-2 text-sm" /></label>
            </div>
            {custCompany && (
              <label className="block font-medium">Company (optional)<input value={custCompany} onChange={(e) => setCustCompany(e.target.value)} className="mt-1 w-full rounded border border-border bg-background px-3 py-2 text-sm" /></label>
            )}
            {cartNeedsAddress && (
              <label className="block font-medium">Delivery Address *<textarea required rows={2} value={custAddress} onChange={(e) => setCustAddress(e.target.value)} className="mt-1 w-full rounded border border-border bg-background px-3 py-2 text-sm" placeholder="Flat, street, city, state, pincode" /></label>
            )}
            <label className="block font-medium">Order Notes (optional)<input value={custNotes} onChange={(e) => setCustNotes(e.target.value)} className="mt-1 w-full rounded border border-border bg-background px-3 py-2 text-sm" /></label>

            {/* Payment Options */}
            <div className="space-y-2 rounded-lg border border-border bg-muted/20 p-3">
              <p className="font-bold text-foreground">Payment Option</p>
              {data.paymentOptions.length > 0 && (
                <label className="flex items-center gap-2">
                  <input type="radio" checked={payChoice === 'gateway'} onChange={() => setPayChoice('gateway')} />
                  Pay using {data.tenant.name}&apos;s connected gateway
                </label>
              )}
              {payChoice === 'gateway' && data.paymentOptions.length > 0 && (
                <select aria-label="Select payment gateway" value={selectedConnId} onChange={(e) => setSelectedConnId(e.target.value)} className="w-full rounded border border-border bg-background px-3 py-2 text-sm">
                  {data.paymentOptions.map((po) => (
                    <option key={po.connectionId} value={po.connectionId}>{po.label} ({po.isOffline ? 'Manual Verify' : po.environment})</option>
                  ))}
                </select>
              )}
              {payChoice === 'gateway' && activePayOpt?.isOffline && (
                <div className="space-y-2 pt-1">
                  <PaymentMethodDetails
                    provider={activePayOpt.provider}
                    publicConfig={activePayOpt.publicConfig}
                    totalMinor={cartSubtotal}
                    currency={cart[0]?.currency || data.currency}
                    formattedAmount={formatMinor(cartSubtotal, cart[0]?.currency || data.currency)}
                    referenceNote={`Store Order · ${data.tenant.name}`}
                  />
                  <input value={utrRef} onChange={(e) => setUtrRef(e.target.value)} placeholder="Optional UTR / Reference number if already paid" className="w-full rounded border border-border bg-background px-3 py-2 text-xs" />
                </div>
              )}
              {(data.config.allowPayLater || data.paymentOptions.length === 0) && (
                <label className="flex items-center gap-2">
                  <input type="radio" checked={payChoice === 'pay_later'} onChange={() => setPayChoice('pay_later')} />
                  Place Order &amp; Pay Later / Cash on Delivery
                </label>
              )}
            </div>
          </form>
        )}
      </AdminModal>

      {/* Track Orders & Bookings by Registered Phone + Verification Modal */}
      <AdminModal
        open={trackOpen}
        onClose={() => setTrackOpen(false)}
        title="Track Your Orders & Bookings"
        subtitle={`Enter your contact number plus your registered email or reference ID to view orders with ${data.tenant.name}.`}
        size="md"
        busy={trackBusy}
      >
        <form onSubmit={(e) => void handleLookupOrders(e)} className="space-y-3 text-xs">
          <label className="block font-medium">Registered Phone / WhatsApp Number *
            <input required minLength={7} type="tel" value={trackPhone} onChange={(e) => setTrackPhone(e.target.value)} placeholder="+91 98XXXXXXXX" className="mt-1 w-full rounded border border-border bg-background px-3 py-2 text-sm" />
          </label>
          <label className="block font-medium">Verification: Email Address or Order/Booking Ref *
            <input required minLength={3} value={trackVerify} onChange={(e) => setTrackVerify(e.target.value)} placeholder="you@example.com or ORD-2027-XXXXXX" className="mt-1 w-full rounded border border-border bg-background px-3 py-2 text-sm" />
          </label>
          {trackErr && <div role="alert" className="rounded bg-red-50 px-3 py-2 text-red-800">{trackErr}</div>}
          <button type="submit" disabled={trackBusy} className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-[#006B5C] px-4 py-2 font-semibold text-white">
            {trackBusy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            Find My Orders &amp; Bookings
          </button>
        </form>
        {trackResults && (
          <div className="mt-4 space-y-3 text-xs">
            <p className="font-bold text-foreground">Orders ({trackResults.orders.length})</p>
            {trackResults.orders.length === 0 ? (
              <p className="text-muted-foreground">No orders found for this number.</p>
            ) : (
              trackResults.orders.map((o) => (
                <div key={o.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border p-3">
                  <div>
                    <p className="font-mono font-bold">{o.ref} · <span className="uppercase text-[#006B5C]">{o.status}</span></p>
                    <p className="text-muted-foreground">{o.items.map((i) => `${i.name_snapshot} ×${i.quantity}`).join(', ')}</p>
                    <p className="font-mono capitalize">{formatMinor(o.totalMinor, o.currency)} · {o.paymentStatus.replaceAll('_', ' ')}</p>
                  </div>
                  <a href={o.trackUrl} className="rounded border border-[#006B5C] px-2.5 py-1 font-semibold text-[#006B5C]">Track</a>
                </div>
              ))
            )}
            <p className="pt-2 font-bold text-foreground">Bookings ({trackResults.bookings.length})</p>
            {trackResults.bookings.length === 0 ? (
              <p className="text-muted-foreground">No bookings found for this number.</p>
            ) : (
              trackResults.bookings.map((b) => (
                <div key={b.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border p-3">
                  <div>
                    <p className="font-mono font-bold">{b.ref} · <span className="uppercase text-[#006B5C]">{b.status}</span></p>
                    <p className="text-muted-foreground">{b.serviceName} ({b.bookingKind})</p>
                    <p className="font-mono">{new Date(b.startsAt).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })}</p>
                  </div>
                  <a href={b.trackUrl} className="rounded border border-[#006B5C] px-2.5 py-1 font-semibold text-[#006B5C]">Track</a>
                </div>
              ))
            )}
          </div>
        )}
      </AdminModal>

      {/* Order Confirmation Modal — Responsive & container-adaptive with pinned action footer */}
      <AdminModal
        open={Boolean(confirmed)}
        onClose={() => setConfirmed(null)}
        title="Order Placed!"
        subtitle={confirmed ? `Reference: ${confirmed.orderNumber}` : ''}
        size="lg"
        footer={
          confirmed ? (
            <>
              <button
                type="button"
                onClick={() => setConfirmed(null)}
                className="w-full rounded-lg border border-border px-4 py-2 text-xs font-semibold hover:bg-muted sm:w-auto"
              >
                Continue Shopping
              </button>
              <a
                href={confirmed.trackingUrl}
                className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-border px-4 py-2 text-xs font-semibold hover:bg-muted sm:w-auto"
              >
                <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                Track Order
              </a>
              {confirmed.checkoutUrl && (
                <a
                  href={confirmed.checkoutUrl}
                  className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-[#006B5C] px-4 py-2 text-xs font-semibold text-white hover:bg-[#00584B] sm:w-auto"
                >
                  Pay Now
                </a>
              )}
            </>
          ) : undefined
        }
      >
        {confirmed && (
          <div className="min-w-0 space-y-4 text-xs">
            <div className="flex items-start gap-2.5 rounded-xl bg-[#E6F4EE] p-3 text-[#00473D]">
              <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
              <div className="min-w-0">
                <p className="break-words font-bold">Thank you! Order {confirmed.orderNumber} is confirmed.</p>
                <p className="mt-0.5 font-mono">Total: {formatMinor(confirmed.totalMinor, confirmed.currency)}</p>
              </div>
            </div>
            {confirmed.offlineOption && (
              <PaymentMethodDetails
                provider={confirmed.offlineOption.provider}
                publicConfig={confirmed.offlineOption.publicConfig}
                totalMinor={confirmed.amountPayableNowMinor || confirmed.totalMinor}
                currency={confirmed.currency}
                formattedAmount={formatMinor(confirmed.amountPayableNowMinor || confirmed.totalMinor, confirmed.currency)}
                referenceNote={`Order ${confirmed.orderNumber}`}
              />
            )}
          </div>
        )}
      </AdminModal>
    </div>
  );
}
