'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import {
  CheckCircle2,
  CreditCard,
  FileDown,
  Loader2,
  Package,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import { BizVoxaLogo } from '@/components/bizvoxa/bizvoxa-logo';
import { PaymentMethodDetails } from '@/components/bizvoxa/payment-method-details';
import { launchGatewayCheckout } from '@/components/bizvoxa/gateway-checkout-launcher';
import { useGlobalConfig } from '@/components/bizvoxa/global-config-provider';
import type { PaymentProvider } from '@/lib/payments/adapter';

interface PaymentOption {
  connectionId: string;
  provider: PaymentProvider;
  label: string;
  environment: 'sandbox' | 'live';
  isOffline: boolean;
  publicConfig: Record<string, unknown>;
}

interface TrackPayload {
  found: boolean;
  kind?: 'order' | 'booking';
  ref?: string;
  businessName?: string;
  shopUrl?: string | null;
  bookingUrl?: string | null;
  status?: string;
  paymentStatus?: string;
  requiresVerification?: boolean;
  error?: string;
  order?: {
    orderNumber: string;
    paymentStatus: string;
    fulfillmentStatus: string;
    trackingCode: string | null;
    trackingUrl: string | null;
    subtotalMinor: number;
    taxMinor: number;
    shippingMinor: number;
    totalMinor: number;
    amountPaidMinor: number;
    balanceMinor: number;
    currency: string;
    customerName: string | null;
    shippingAddress: string | null;
    items: Array<{ name_snapshot: string; sku_snapshot: string; quantity: number; line_total_minor: number }>;
    receiptPath: string | null;
    events: Array<{ id: string; event_type: string; note: string | null; created_at: string }>;
  };
  booking?: {
    status: string;
    serviceName: string;
    bookingKind: string;
    resourceName: string | null;
    staffName: string | null;
    startsAt: string;
    endsAt: string;
    timeZone: string;
    priceMinor: number;
    currency: string;
    customerName: string;
    receiptPath: string | null;
    canCancel: boolean;
    cancelReason: string | null;
    needsPayment: boolean;
  };
  paymentOptions?: PaymentOption[];
}

export function PublicTrackClient({ refCode }: { refCode: string }) {
  const { formatMinor } = useGlobalConfig();
  const [data, setData] = useState<TrackPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [last4, setLast4] = useState('');
  const [actionBusy, setActionBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: 'ok' | 'err'; text: string } | null>(null);
  const [selectedConn, setSelectedConn] = useState('');
  const [offlineResult, setOfflineResult] = useState<PaymentOption | null>(null);

  const load = useCallback(async (pin?: string) => {
    setLoading(true);
    setMsg(null);
    try {
      const qs = pin ? `?last4=${encodeURIComponent(pin)}` : '';
      const res = await fetch(`/api/public/track/${encodeURIComponent(refCode)}${qs}`, { cache: 'no-store' });
      const body = (await res.json()) as TrackPayload;
      setData(body);
      if (body.paymentOptions?.length) setSelectedConn(body.paymentOptions[0].connectionId);
      if (pin && body.requiresVerification) {
        setMsg({ tone: 'err', text: 'Phone digits did not match our records. Please enter the last 4 digits of your registered phone number.' });
      }
    } catch {
      setData({ found: false, error: 'Unable to check tracking status right now.' });
    } finally {
      setLoading(false);
    }
  }, [refCode]);

  useEffect(() => {
    void load();
  }, [load]);

  async function handleVerify(e: React.FormEvent) {
    e.preventDefault();
    if (!/^\d{4}$/.test(last4)) {
      setMsg({ tone: 'err', text: 'Enter exactly 4 numeric digits.' });
      return;
    }
    await load(last4);
  }

  async function handlePayNow() {
    if (!selectedConn) return;
    setActionBusy(true);
    setMsg(null);
    try {
      const res = await fetch(`/api/public/track/${encodeURIComponent(refCode)}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'pay_now', phoneLast4: last4, connectionId: selectedConn }),
      });
      const body = (await res.json()) as {
        error?: string;
        checkout?: { checkoutMode?: 'redirect' | 'razorpay_modal' | 'payu_form' | 'manual' | null; checkoutUrl?: string | null; gatewayPayloadMeta?: Record<string, unknown> | null; offlineDetails?: PaymentOption | null };
      };
      if (!res.ok || !body.checkout) {
        setMsg({ tone: 'err', text: body.error ?? 'Could not initiate payment.' });
        return;
      }
      if (body.checkout.checkoutMode === 'manual' && body.checkout.offlineDetails) {
        setOfflineResult(body.checkout.offlineDetails);
        setMsg({ tone: 'ok', text: 'Manual payment details displayed below. Share your UTR after paying.' });
      } else if (body.checkout.checkoutMode && body.checkout.checkoutMode !== 'manual') {
        await launchGatewayCheckout({
          checkoutMode: body.checkout.checkoutMode,
          checkoutUrl: body.checkout.checkoutUrl ?? null,
          gatewayPayloadMeta: body.checkout.gatewayPayloadMeta ?? null,
          onCancelled: (m) => setMsg({ tone: 'err', text: m }),
          onError: (m) => setMsg({ tone: 'err', text: m }),
        });
      }
    } catch {
      setMsg({ tone: 'err', text: 'Network error launching payment.' });
    } finally {
      setActionBusy(false);
    }
  }

  async function handleCancelBooking() {
    setActionBusy(true);
    setMsg(null);
    try {
      const res = await fetch(`/api/public/track/${encodeURIComponent(refCode)}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'cancel_booking', phoneLast4: last4 }),
      });
      const body = (await res.json()) as { error?: string };
      if (!res.ok) {
        setMsg({ tone: 'err', text: body.error ?? 'Could not cancel booking.' });
        return;
      }
      setMsg({ tone: 'ok', text: 'Booking cancelled and slot released.' });
      await load(last4);
    } finally {
      setActionBusy(false);
    }
  }

  return (
    <div className="min-h-screen bg-[#F7F9FC] px-4 py-10 text-[#101828]">
      <div className="mx-auto max-w-2xl space-y-6">
        <div className="flex items-center justify-between">
          <BizVoxaLogo variant="full" className="h-7" />
          <Link href="/" className="text-xs font-semibold text-[#006B5C] hover:underline">Home</Link>
        </div>

        <div className="rounded-2xl border border-[#E4E9F0] bg-white p-6 shadow-xs">
          {loading ? (
            <div className="flex items-center justify-center py-10"><Loader2 className="h-6 w-6 animate-spin text-[#006B5C]" /></div>
          ) : !data?.found ? (
            <div className="space-y-2 py-8 text-center">
              <XCircle className="mx-auto h-8 w-8 text-red-500" />
              <h1 className="text-lg font-bold">Reference Not Found</h1>
              <p className="text-xs text-[#475467]">{data?.error ?? 'Check your order or booking reference and try again.'}</p>
            </div>
          ) : data.requiresVerification ? (
            <form onSubmit={(e) => void handleVerify(e)} className="space-y-4">
              <div className="flex items-center gap-2 text-[#006B5C]">
                <ShieldCheck className="h-5 w-5" />
                <span className="text-xs font-bold uppercase tracking-wide">Privacy Check</span>
              </div>
              <h1 className="text-xl font-extrabold">{data.businessName} · <span className="font-mono">{data.ref}</span></h1>
              <p className="text-xs text-[#475467]">
                Status: <strong className="uppercase">{data.status}</strong>. Enter the <strong>last 4 digits</strong> of your phone number to view full details, receipts, or manage this {data.kind}.
              </p>
              {msg && <div className="rounded-lg bg-red-50 px-3 py-2 text-xs text-red-800">{msg.text}</div>}
              <div className="flex gap-2">
                <input
                  inputMode="numeric"
                  maxLength={4}
                  required
                  value={last4}
                  onChange={(e) => setLast4(e.target.value.replace(/\D/g, '').slice(0, 4))}
                  placeholder="e.g. 4321"
                  className="w-40 rounded-lg border border-[#E4E9F0] px-3 py-2 font-mono text-sm tracking-widest"
                />
                <button type="submit" className="rounded-lg bg-[#006B5C] px-4 py-2 text-xs font-semibold text-white">Verify &amp; View</button>
              </div>
            </form>
          ) : (
            <div className="space-y-5 text-xs">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <p className="text-[10px] font-bold uppercase tracking-wide text-[#006B5C]">{data.businessName} · {data.kind}</p>
                  <h1 className="font-mono text-xl font-extrabold">{data.ref}</h1>
                </div>
                <span className="rounded-full bg-[#E6F4EE] px-3 py-1 font-bold uppercase text-[#00473D]">
                  {data.order?.fulfillmentStatus || data.booking?.status}
                </span>
              </div>

              {msg && (
                <div className={`rounded-lg px-3 py-2 ${msg.tone === 'ok' ? 'bg-[#E6F4EE] text-[#00473D]' : 'bg-red-50 text-red-800'}`}>
                  {msg.text}
                </div>
              )}

              {data.order && (
                <>
                  <div className="rounded-lg border border-[#E4E9F0] p-3 space-y-1.5">
                    <p className="flex items-center gap-1.5 font-bold"><Package className="h-3.5 w-3.5 text-[#006B5C]" /> Order Items</p>
                    <ul className="divide-y divide-[#E4E9F0]">
                      {data.order.items.map((it, i) => (
                        <li key={i} className="flex justify-between py-1.5">
                          <span>{it.name_snapshot} ×{it.quantity}</span>
                          <span className="font-mono font-semibold">{formatMinor(Number(it.line_total_minor), data.order!.currency)}</span>
                        </li>
                      ))}
                    </ul>
                    <div className="flex justify-between border-t border-[#E4E9F0] pt-2 font-mono font-bold">
                      <span>Total / Paid / Balance</span>
                      <span>
                        {formatMinor(data.order.totalMinor, data.order.currency)} / {formatMinor(data.order.amountPaidMinor, data.order.currency)} / {formatMinor(data.order.balanceMinor, data.order.currency)}
                      </span>
                    </div>
                  </div>
                  {data.order.trackingCode && (
                    <p className="rounded-lg bg-[#F7F9FC] p-3 font-mono">
                      Courier Ref: <strong>{data.order.trackingCode}</strong>{' '}
                      {data.order.trackingUrl && <a href={data.order.trackingUrl} target="_blank" rel="noopener noreferrer" className="ml-2 text-[#006B5C] underline">Live Courier Link</a>}
                    </p>
                  )}
                  {data.order.receiptPath && (
                    <a href={`${data.order.receiptPath}?format=pdf`} className="inline-flex items-center gap-1.5 rounded-lg border border-[#E4E9F0] px-3.5 py-2 font-semibold">
                      <FileDown className="h-3.5 w-3.5" /> Download Receipt PDF
                    </a>
                  )}
                </>
              )}

              {data.booking && (
                <div className="space-y-2 rounded-lg border border-[#E4E9F0] p-4">
                  <p className="text-sm font-bold">{data.booking.serviceName} ({data.booking.bookingKind})</p>
                  <p>Customer: <strong>{data.booking.customerName}</strong></p>
                  <p>When: <strong>{new Date(data.booking.startsAt).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short', timeZone: data.booking.timeZone })} ({data.booking.timeZone})</strong></p>
                  {data.booking.resourceName && <p>Seat / Room: <strong>{data.booking.resourceName}</strong></p>}
                  {data.booking.staffName && <p>Staff: <strong>{data.booking.staffName}</strong></p>}
                  <p>Amount: <strong className="font-mono">{data.booking.priceMinor === 0 ? 'Free' : formatMinor(data.booking.priceMinor, data.booking.currency)}</strong></p>
                  <div className="flex flex-wrap gap-2 pt-2">
                    {data.booking.receiptPath && (
                      <a href={`${data.booking.receiptPath}?format=pdf`} className="inline-flex items-center gap-1.5 rounded-lg border border-[#E4E9F0] px-3 py-1.5 font-semibold">
                        <FileDown className="h-3.5 w-3.5" /> Receipt PDF
                      </a>
                    )}
                    {data.booking.canCancel && (
                      <button type="button" disabled={actionBusy} onClick={() => void handleCancelBooking()} className="rounded-lg border border-red-300 px-3 py-1.5 font-semibold text-red-700 hover:bg-red-50">
                        Cancel Booking
                      </button>
                    )}
                    {!data.booking.canCancel && data.booking.cancelReason && (
                      <span className="text-[11px] text-[#667085]">{data.booking.cancelReason}</span>
                    )}
                  </div>
                </div>
              )}

              {(data.paymentOptions?.length ?? 0) > 0 && (
                <div className="space-y-3 rounded-lg border border-[#009F88]/30 bg-[#E6F4EE]/40 p-4">
                  <p className="flex items-center gap-1.5 font-bold text-[#00473D]">
                    <CreditCard className="h-4 w-4" /> Complete Payment
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <select value={selectedConn} onChange={(e) => setSelectedConn(e.target.value)} className="flex-1 rounded border border-[#E4E9F0] bg-white px-3 py-2 text-xs">
                      {data.paymentOptions!.map((po) => (
                        <option key={po.connectionId} value={po.connectionId}>{po.label} ({po.isOffline ? 'Manual Verify' : po.environment})</option>
                      ))}
                    </select>
                    <button type="button" disabled={actionBusy} onClick={() => void handlePayNow()} className="inline-flex items-center gap-1 rounded-lg bg-[#006B5C] px-4 py-2 font-semibold text-white">
                      {actionBusy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                      Pay Now
                    </button>
                  </div>
                  {offlineResult && (
                    <PaymentMethodDetails
                      provider={offlineResult.provider}
                      publicConfig={offlineResult.publicConfig}
                      totalMinor={data.order?.balanceMinor || data.booking?.priceMinor || 0}
                      currency={data.order?.currency || data.booking?.currency || 'INR'}
                      formattedAmount={formatMinor(
                        data.order?.balanceMinor || data.booking?.priceMinor || 0,
                        data.order?.currency || data.booking?.currency || 'INR'
                      )}
                      referenceNote={data.ref || 'Payment'}
                    />
                  )}
                </div>
              )}

              {(data.order?.events?.length ?? 0) > 0 && (
                <div className="rounded-lg border border-[#E4E9F0] p-3">
                  <p className="mb-2 flex items-center gap-1 font-bold"><CheckCircle2 className="h-3.5 w-3.5 text-[#006B5C]" /> Timeline</p>
                  <ul className="space-y-1 text-[11px] text-[#475467]">
                    {data.order!.events.map((ev) => (
                      <li key={ev.id}><strong className="font-mono text-[#101828]">{ev.event_type}</strong> — {ev.note ?? ''}</li>
                    ))}
                  </ul>
                </div>
              )}

              <div className="flex flex-wrap gap-3 pt-2">
                {data.shopUrl && <a href={data.shopUrl} className="font-semibold text-[#006B5C] hover:underline">← Back to Store</a>}
                {data.bookingUrl && <a href={data.bookingUrl} className="font-semibold text-[#006B5C] hover:underline">Book Another Slot →</a>}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
