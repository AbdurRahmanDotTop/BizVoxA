'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Armchair,
  Building2,
  CalendarDays,
  CheckCircle2,
  Clock,
  Loader2,
  Mail,
  MessageCircle,
  Phone,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  UserCheck,
} from 'lucide-react';
import { useGlobalConfig } from './global-config-provider';
import { PaymentMethodDetails } from './payment-method-details';
import { launchGatewayCheckout } from './gateway-checkout-launcher';
import type { BookingKind, BookingPageConfig } from '@/lib/booking/share';
import type { PaymentProvider } from '@/lib/payments/adapter';

interface PublicPayOption {
  connectionId: string;
  provider: PaymentProvider;
  label: string;
  environment: 'sandbox' | 'live';
  isOffline: boolean;
  publicConfig: Record<string, unknown>;
}

interface LiveService {
  id: string;
  name: string;
  description: string;
  price_minor: number;
  currency: string;
  duration_minutes: number;
  payment_mode: string;
  booking_kind?: BookingKind;
  meeting_type?: string;
}

interface LiveResource {
  id: string;
  name: string;
  kind: string;
  capacity: number;
}

interface LiveStaff {
  id: string;
  display_name: string;
  role_title?: string | null;
}

interface SlotOption {
  startsAtIso: string;
  endsAtIso: string;
  label: string;
  availableResourceIds: string[];
  availableStaffIds: string[];
}

interface AvailabilityResponse {
  isoDate: string;
  timeZone: string;
  isWorkingDay: boolean;
  isHolidayBlocked: boolean;
  holidayReason: string | null;
  totalSeats?: number;
  slots: SlotOption[];
  resources: LiveResource[];
  staff: LiveStaff[];
}

interface BusinessMeta {
  name: string;
  slug: string;
  timezone?: string;
  workingDays?: number[];
  bookingConfig?: BookingPageConfig;
  whatsappNumber?: string;
  shopUrl?: string | null;
  waBookingUrl?: string | null;
}

function getDefaultDateIso(): string {
  const dt = new Date(Date.now() + 86_400_000);
  const y = dt.getFullYear();
  const m = String(dt.getMonth() + 1).padStart(2, '0');
  const d = String(dt.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function PublicBookingClient({ slug }: { slug: string }) {
  const { formatMinor } = useGlobalConfig();
  const [loading, setLoading] = useState(true);
  const [notFound, setNotFound] = useState(false);
  const [business, setBusiness] = useState<BusinessMeta | null>(null);
  const [services, setServices] = useState<LiveService[]>([]);
  const [kindFilter, setKindFilter] = useState<'all' | BookingKind>('all');

  const [serviceId, setServiceId] = useState('');
  const [selectedDate, setSelectedDate] = useState(getDefaultDateIso);

  const [availLoading, setAvailLoading] = useState(false);
  const [availability, setAvailability] = useState<AvailabilityResponse | null>(null);
  const [availError, setAvailError] = useState<string | null>(null);

  const [selectedSlotIso, setSelectedSlotIso] = useState('');
  const [resourceId, setResourceId] = useState('');
  const [staffId, setStaffId] = useState('');

  // Customer details — phone triggers automatic lookup & autofill for returning customers
  const [customerPhone, setCustomerPhone] = useState('');
  const [customerName, setCustomerName] = useState('');
  const [customerEmail, setCustomerEmail] = useState('');
  const [customerCompany, setCustomerCompany] = useState('');
  const [notes, setNotes] = useState('');

  const [lookupState, setLookupState] = useState<'idle' | 'loading' | 'found' | 'not_found'>('idle');
  const lastLookupDigitsRef = useRef<string>('');

  const [message, setMessage] = useState<{
    kind: 'ok' | 'err';
    text: string;
    waShareUrl?: string | null;
    trackingUrl?: string | null;
    checkoutUrl?: string | null;
    offlineOpt?: PublicPayOption | null;
    offlineAmountMinor?: number;
    offlineCurrency?: string;
    emailStatus?: string | null;
    waStatus?: string | null;
    details?: string[];
  } | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [paymentOptions, setPaymentOptions] = useState<PublicPayOption[]>([]);
  const [selectedConnId, setSelectedConnId] = useState('');
  const [offlineRefNote, setOfflineRefNote] = useState('');

  useEffect(() => {
    let cancelled = false;
    async function init() {
      try {
        const res = await fetch(`/api/public/book/${encodeURIComponent(slug)}`, { cache: 'no-store' });
        if (cancelled) return;
        if (res.status === 404) {
          setNotFound(true);
          return;
        }
        if (res.ok) {
          const data = (await res.json()) as {
            found: boolean;
            business?: BusinessMeta;
            services?: LiveService[];
            paymentOptions?: PublicPayOption[];
          };
          if (!data.found) {
            setNotFound(true);
            return;
          }
          setBusiness(data.business ?? { name: slug, slug });
          const svcList = data.services ?? [];
          setServices(svcList);
          const opts = data.paymentOptions ?? [];
          setPaymentOptions(opts);
          if (opts.length > 0) setSelectedConnId(opts[0].connectionId);
          const defKind = data.business?.bookingConfig?.defaultKind ?? 'all';
          setKindFilter(defKind);
          const firstMatch =
            defKind === 'all' ? svcList[0] : (svcList.find((s) => (s.booking_kind ?? 'appointment') === defKind) ?? svcList[0]);
          if (firstMatch) setServiceId(firstMatch.id);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    void init();
    return () => { cancelled = true; };
  }, [slug]);

  const fetchAvailability = useCallback(async () => {
    if (!serviceId || !selectedDate) return;
    setAvailLoading(true);
    setAvailError(null);
    setSelectedSlotIso('');
    setResourceId('');
    setStaffId('');
    try {
      const qs = new URLSearchParams({
        serviceId,
        date: selectedDate,
      });
      const res = await fetch(`/api/public/book/${encodeURIComponent(slug)}/availability?${qs.toString()}`, {
        cache: 'no-store',
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        setAvailError(body.error ?? 'Could not load available slots.');
        setAvailability(null);
        return;
      }
      const data = (await res.json()) as AvailabilityResponse;
      setAvailability(data);
      if (data.slots.length > 0) {
        const firstSlot = data.slots[0];
        setSelectedSlotIso(firstSlot.startsAtIso);
        if (firstSlot.availableResourceIds.length > 0) {
          setResourceId(firstSlot.availableResourceIds[0]);
        }
      }
    } catch {
      setAvailError('Network error while checking availability.');
      setAvailability(null);
    } finally {
      setAvailLoading(false);
    }
  }, [slug, serviceId, selectedDate]);

  useEffect(() => {
    if (serviceId && selectedDate) {
      void fetchAvailability();
    }
  }, [serviceId, selectedDate, fetchAvailability]);

  // Automatic returning-customer lookup when phone number reaches >= 10 digits (debounced)
  useEffect(() => {
    const digits = customerPhone.replace(/\D/g, '');
    if (digits.length < 10) {
      lastLookupDigitsRef.current = '';
      setLookupState('idle');
      return;
    }
    if (digits === lastLookupDigitsRef.current) return;

    let cancelled = false;
    const timer = setTimeout(async () => {
      setLookupState('loading');
      try {
        const qs = new URLSearchParams({ phone: customerPhone.trim() });
        const res = await fetch(`/api/public/book/${encodeURIComponent(slug)}/contact-lookup?${qs.toString()}`, {
          cache: 'no-store',
        });
        if (cancelled) return;
        lastLookupDigitsRef.current = digits;
        if (!res.ok) {
          setLookupState('idle');
          return;
        }
        const data = (await res.json()) as {
          found?: boolean;
          contact?: { name?: string; email?: string; company?: string };
        };
        if (data.found && data.contact) {
          if (data.contact.name) setCustomerName(data.contact.name);
          if (data.contact.email) setCustomerEmail(data.contact.email);
          if (data.contact.company) setCustomerCompany(data.contact.company);
          setLookupState('found');
        } else {
          setLookupState('not_found');
        }
      } catch {
        if (!cancelled) setLookupState('idle');
      }
    }, 400);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [customerPhone, slug]);

  const activeSlot = availability?.slots.find((s) => s.startsAtIso === selectedSlotIso) ?? null;
  const allCandidateResources = availability?.resources ?? [];
  const availableResourceIdSet = new Set(activeSlot?.availableResourceIds ?? []);
  const availableStaff = activeSlot
    ? (availability?.staff ?? []).filter((s) => activeSlot.availableStaffIds.includes(s.id))
    : [];

  // Keep selected seat strictly valid & auto-select first free seat when changing slot
  useEffect(() => {
    if (!activeSlot) return;
    if (allCandidateResources.length > 0) {
      if (!resourceId || !activeSlot.availableResourceIds.includes(resourceId)) {
        setResourceId(activeSlot.availableResourceIds[0] ?? '');
      }
    } else if (resourceId) {
      setResourceId('');
    }
    if (staffId && !activeSlot.availableStaffIds.includes(staffId)) setStaffId('');
  }, [activeSlot, allCandidateResources.length, resourceId, staffId]);

  const cfg = business?.bookingConfig;
  const hasAppointments = services.some((s) => (s.booking_kind ?? 'appointment') === 'appointment');
  const hasMeetings = services.some((s) => (s.booking_kind ?? 'appointment') === 'meeting');
  const filteredServices =
    kindFilter === 'all' ? services : services.filter((s) => (s.booking_kind ?? 'appointment') === kindFilter);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setMessage(null);
    if (!selectedSlotIso) {
      setMessage({ kind: 'err', text: 'Please select an available time slot first.' });
      return;
    }
    if (allCandidateResources.length > 0 && !resourceId) {
      setMessage({ kind: 'err', text: 'Please select 1 available seat for this time slot.' });
      return;
    }
    setSubmitting(true);
    try {
      const res = await fetch(`/api/public/book/${encodeURIComponent(slug)}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          serviceId,
          resourceId: resourceId || undefined,
          staffId: staffId || undefined,
          customerName,
          customerPhone,
          customerEmail,
          company: customerCompany || undefined,
          notes: notes || undefined,
          startsAtIso: selectedSlotIso,
          quantity: 1,
          connectionId: selectedConnId || undefined,
          offlineReferenceNote: offlineRefNote.trim() || undefined,
        }),
      });
      const body = (await res.json().catch(() => ({}))) as {
        error?: string;
        confirmationMessage?: string;
        whatsappShareUrl?: string;
        trackingUrl?: string;
        checkout?: {
          checkoutMode?: 'redirect' | 'razorpay_modal' | 'payu_form' | 'manual' | null;
          checkoutUrl?: string | null;
          gatewayPayloadMeta?: Record<string, unknown> | null;
        } | null;
        notifications?: { email?: string; whatsapp?: string };
        contactSync?: { created?: boolean };
        data?: {
          id: string;
          status: string;
          price_minor?: number;
          currency?: string;
          service_name?: string;
          booking_kind?: string;
          starts_at?: string;
          resource_name?: string | null;
          staff_name?: string | null;
        };
      };
      if (!res.ok) {
        setMessage({ kind: 'err', text: body.error ?? 'Could not reserve slot.' });
        if (res.status === 409) {
          void fetchAvailability();
        }
        return;
      }
      const whenLabel = body.data?.starts_at
        ? new Date(body.data.starts_at).toLocaleString('en-IN', {
            dateStyle: 'medium',
            timeStyle: 'short',
            timeZone: availability?.timeZone || business?.timezone || 'Asia/Kolkata',
          })
        : '';
      const details = [
        `Ref: ${body.data?.id.slice(0, 8).toUpperCase()}`,
        `Type: ${body.data?.booking_kind === 'meeting' ? 'Meeting' : 'Appointment'}`,
        `Service: ${body.data?.service_name ?? 'Booking'}`,
        whenLabel ? `When: ${whenLabel}` : '',
        body.data?.resource_name ? `Seat/Room: ${body.data.resource_name}` : '',
        body.data?.staff_name ? `Staff: ${body.data.staff_name}` : '',
        `Status: ${body.data?.status ?? 'created'}`,
      ].filter(Boolean);

      const chosenOpt = paymentOptions.find((o) => o.connectionId === selectedConnId) ?? null;
      setMessage({
        kind: 'ok',
        text: `${body.data?.booking_kind === 'meeting' ? 'Meeting' : 'Appointment'} ${body.data?.status ?? 'created'}! ${body.confirmationMessage ?? ''}`,
        waShareUrl: body.whatsappShareUrl ?? null,
        trackingUrl: body.trackingUrl ?? null,
        checkoutUrl: body.checkout?.checkoutUrl ?? null,
        offlineOpt: body.checkout?.checkoutMode === 'manual' ? chosenOpt : null,
        offlineAmountMinor: Number(body.data?.price_minor ?? 0),
        offlineCurrency: body.data?.currency ?? 'INR',
        emailStatus: body.notifications?.email ?? null,
        waStatus: body.notifications?.whatsapp ?? null,
        details,
      });
      if (body.checkout?.checkoutMode && body.checkout.checkoutMode !== 'manual') {
        await launchGatewayCheckout({
          checkoutMode: body.checkout.checkoutMode,
          checkoutUrl: body.checkout.checkoutUrl ?? null,
          gatewayPayloadMeta: body.checkout.gatewayPayloadMeta ?? null,
          onCancelled: (m) => setMessage((prev) => prev ? { ...prev, text: `${prev.text} (${m})` } : prev),
          onError: (m) => setMessage((prev) => prev ? { ...prev, text: `${prev.text} (${m})` } : prev),
        });
      }
      void fetchAvailability();
    } catch {
      setMessage({ kind: 'err', text: 'Network error while submitting booking. Please retry.' });
    } finally {
      setSubmitting(false);
    }
  }

  if (loading) {
    return <p className="rounded-xl border border-border bg-card p-6 text-sm text-muted-foreground">Loading live booking availability...</p>;
  }

  if (notFound) {
    return (
      <div className="rounded-xl border border-border bg-card p-8 text-center">
        <h2 className="text-lg font-bold text-[#101828]">Booking page not found</h2>
        <p className="mt-2 text-sm text-[#475467]">
          No active business booking page exists for <code className="font-mono">{slug}</code>. Check the shared link or QR code.
        </p>
      </div>
    );
  }

  if (services.length === 0) {
    return (
      <div className="space-y-4 rounded-xl border border-border bg-card p-6 text-center">
        <p className="text-sm font-medium text-[#101828]">
          {business?.name ?? slug} has not published active appointments or meetings yet.
        </p>
        {business?.waBookingUrl && (
          <a
            href={business.waBookingUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#006B5C] px-4 py-2 text-sm font-semibold text-white hover:bg-[#00584B]"
          >
            <MessageCircle className="h-4 w-4" aria-hidden="true" />Message on WhatsApp
          </a>
        )}
      </div>
    );
  }

  const selectedService = services.find((s) => s.id === serviceId);
  const tzLabel = availability?.timeZone || business?.timezone || 'Asia/Kolkata';
  const totalSeatsCount = allCandidateResources.length;
  const freeSeatsCount = activeSlot ? activeSlot.availableResourceIds.length : totalSeatsCount;

  return (
    <form onSubmit={(e) => void handleSubmit(e)} className="grid gap-4 rounded-2xl border border-border bg-card p-5 shadow-sm sm:grid-cols-2 sm:p-6">
      <div className="sm:col-span-2 flex flex-wrap items-center justify-between gap-3 border-b border-border pb-4">
        <div>
          <div className="flex items-center gap-2">
            <CalendarDays className="h-5 w-5 text-[#006B5C]" aria-hidden="true" />
            <h2 className="text-lg font-bold text-[#101828]">
              {cfg?.pageTitle || `Book with ${business?.name ?? slug}`}
            </h2>
          </div>
          {cfg?.pageSubtitle && <p className="mt-1 text-xs text-[#475467]">{cfg.pageSubtitle}</p>}
        </div>
        {business?.waBookingUrl && (
          <a
            href={business.waBookingUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#006B5C]/40 bg-[#E6F4EE] px-3 py-1.5 text-xs font-semibold text-[#00473D] hover:bg-[#d3ece1]"
          >
            <MessageCircle className="h-3.5 w-3.5" aria-hidden="true" />Book on WhatsApp
          </a>
        )}
      </div>

      {cfg?.welcomeMessage && (
        <p className="sm:col-span-2 rounded-lg bg-muted/50 px-3.5 py-2.5 text-xs text-[#182230]">
          {cfg.welcomeMessage}
        </p>
      )}

      {hasAppointments && hasMeetings && (
        <div className="sm:col-span-2 flex flex-wrap gap-2" role="group" aria-label="Filter booking type">
          {(['all', 'appointment', 'meeting'] as const).map((k) => (
            <button
              key={k}
              type="button"
              aria-pressed={kindFilter === k}
              onClick={() => {
                setKindFilter(k);
                const list = k === 'all' ? services : services.filter((s) => (s.booking_kind ?? 'appointment') === k);
                if (list[0]) setServiceId(list[0].id);
              }}
              className={`rounded-full px-3 py-1 text-xs font-semibold ${
                kindFilter === k ? 'bg-[#006B5C] text-white' : 'border border-border text-[#475467] hover:bg-muted'
              }`}
            >
              {k === 'all' ? 'All' : k === 'appointment' ? 'Appointments' : 'Meetings'}
            </button>
          ))}
        </div>
      )}

      <label className="text-xs font-medium text-[#101828] sm:col-span-2">
        Select Appointment / Meeting *
        <select required value={serviceId} onChange={(e) => setServiceId(e.target.value)} className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm">
          {filteredServices.map((s) => (
            <option key={s.id} value={s.id}>
              [{(s.booking_kind ?? 'appointment') === 'meeting' ? 'Meeting' : 'Appointment'}] {s.name} ({s.duration_minutes} min · {s.price_minor === 0 ? 'Free' : formatMinor(s.price_minor, s.currency)})
            </option>
          ))}
        </select>
        {selectedService?.description && (
          <span className="mt-1 block text-[11px] font-normal text-[#475467]">{selectedService.description}</span>
        )}
      </label>

      <label className="text-xs font-medium text-[#101828]">
        Choose Date ({tzLabel}) *
        <input
          required
          type="date"
          min={new Date().toISOString().slice(0, 10)}
          value={selectedDate}
          onChange={(e) => setSelectedDate(e.target.value)}
          className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm"
        />
      </label>

      {/* Read-only live Seat Availability summary (replaces manual Quantity input!) */}
      <div className="flex items-end gap-2">
        <div className="flex-1 rounded-md border border-border bg-muted/30 px-3 py-2">
          <p className="text-[11px] font-medium text-[#475467]">Seat Limit (1 Seat / Booking)</p>
          <p className="mt-0.5 text-sm font-semibold text-[#101828]">
            {totalSeatsCount === 0
              ? 'Standard slot'
              : activeSlot
                ? `${freeSeatsCount} of ${totalSeatsCount} available`
                : `${totalSeatsCount} total seat${totalSeatsCount === 1 ? '' : 's'}`}
          </p>
        </div>
        <button
          type="button"
          onClick={() => void fetchAvailability()}
          aria-label="Refresh available slots and seats"
          className="inline-flex h-[46px] items-center justify-center rounded-md border border-border bg-background px-3 text-xs font-semibold text-[#101828] hover:bg-muted"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${availLoading ? 'animate-spin' : ''}`} aria-hidden="true" />
        </button>
      </div>

      {/* Real-time Available Time Slots */}
      <div className="sm:col-span-2 rounded-xl border border-border bg-muted/20 p-3.5">
        <div className="mb-2 flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#101828]">
            <Clock className="h-3.5 w-3.5 text-[#006B5C]" aria-hidden="true" />
            Available Time Slots ({availability?.slots.length ?? 0})
          </span>
          <span className="text-[11px] text-[#475467]">Live availability · {tzLabel}</span>
        </div>

        {availLoading ? (
          <p className="py-3 text-xs text-[#475467]">Checking working hours, holidays, seats &amp; calendar...</p>
        ) : availError ? (
          <p className="inline-flex items-center gap-1.5 py-2 text-xs text-[#912018]">
            <AlertCircle className="h-3.5 w-3.5" aria-hidden="true" />{availError}
          </p>
        ) : availability && availability.isHolidayBlocked ? (
          <p className="rounded-lg bg-[#FEF3C7] px-3 py-2 text-xs font-medium text-[#78350F]">
            Unavailable — Holiday / Blocked Date{availability.holidayReason ? `: ${availability.holidayReason}` : ''}. Please pick another date.
          </p>
        ) : availability && !availability.isWorkingDay ? (
          <p className="rounded-lg bg-[#F2F4F7] px-3 py-2 text-xs font-medium text-[#344054]">
            Closed / Non-working day. Please select a different working date.
          </p>
        ) : !availability || availability.slots.length === 0 ? (
          <p className="rounded-lg bg-[#F2F4F7] px-3 py-2 text-xs font-medium text-[#344054]">
            No free slots left on {selectedDate}. Please choose another date.
          </p>
        ) : (
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 md:grid-cols-4" role="radiogroup" aria-label="Available time slots">
            {availability.slots.map((slot) => {
              const selected = slot.startsAtIso === selectedSlotIso;
              return (
                <button
                  key={slot.startsAtIso}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  onClick={() => setSelectedSlotIso(slot.startsAtIso)}
                  className={`rounded-lg border px-2.5 py-2 text-xs font-semibold transition ${
                    selected
                      ? 'border-[#006B5C] bg-[#006B5C] text-white'
                      : 'border-border bg-card text-[#101828] hover:border-[#006B5C]'
                  }`}
                >
                  {slot.label}
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Visual Single-Seat Selector (Booked seats are automatically unavailable!) */}
      {allCandidateResources.length > 0 && (
        <div className="sm:col-span-2 rounded-xl border border-border bg-card p-3.5">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#101828]">
              <Armchair className="h-3.5 w-3.5 text-[#006B5C]" aria-hidden="true" />
              Select 1 Available Seat / Room *
            </span>
            <span className="text-[11px] text-[#475467]">
              {activeSlot
                ? `${freeSeatsCount} available · ${totalSeatsCount - freeSeatsCount} booked`
                : 'Select a time slot first'}
            </span>
          </div>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 md:grid-cols-4" role="radiogroup" aria-label="Select one available seat">
            {allCandidateResources.map((r) => {
              const isFree = activeSlot ? availableResourceIdSet.has(r.id) : false;
              const isSelected = isFree && resourceId === r.id;
              return (
                <button
                  key={r.id}
                  type="button"
                  role="radio"
                  aria-checked={isSelected}
                  aria-disabled={!isFree}
                  disabled={!isFree}
                  onClick={() => { if (isFree) setResourceId(r.id); }}
                  className={`flex flex-col items-start rounded-lg border px-3 py-2 text-left text-xs transition ${
                    isSelected
                      ? 'border-[#006B5C] bg-[#006B5C] text-white shadow-sm'
                      : isFree
                        ? 'border-border bg-background text-[#101828] hover:border-[#006B5C]'
                        : 'cursor-not-allowed border-dashed border-border bg-muted/50 text-[#667085] opacity-75'
                  }`}
                >
                  <span className="font-semibold">{r.name}</span>
                  <span className={`mt-0.5 text-[10px] font-medium ${isSelected ? 'text-white/90' : isFree ? 'text-[#006B5C]' : 'text-[#912018]'}`}>
                    {!activeSlot ? r.kind : isSelected ? 'Selected (1 seat)' : isFree ? 'Available' : 'Booked'}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Only staff FREE for the selected time slot */}
      {availableStaff.length > 0 && (
        <label className="text-xs font-medium text-[#101828] sm:col-span-2">
          <span className="inline-flex items-center gap-1">
            <UserCheck className="h-3.5 w-3.5 text-[#006B5C]" aria-hidden="true" />
            Available Staff
          </span>
          <select value={staffId} onChange={(e) => setStaffId(e.target.value)} className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm">
            <option value="">Any available ({availableStaff.length} free)</option>
            {availableStaff.map((s) => (
              <option key={s.id} value={s.id}>
                {s.display_name}{s.role_title ? ` — ${s.role_title}` : ''}
              </option>
            ))}
          </select>
        </label>
      )}

      {/* Phone FIRST so returning customers automatically autofill saved details */}
      <div className="sm:col-span-2 space-y-1.5 border-t border-border pt-3">
        <label className="block text-xs font-medium text-[#101828]">
          <span className="inline-flex items-center gap-1">
            <Phone className="h-3.5 w-3.5 text-[#006B5C]" aria-hidden="true" />
            Phone / WhatsApp Number *
            <span className="font-normal text-[#475467]">(enter number to autofill saved contact details)</span>
          </span>
          <input
            required
            minLength={7}
            type="tel"
            value={customerPhone}
            onChange={(e) => setCustomerPhone(e.target.value)}
            placeholder="+91 9876543210"
            className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm"
          />
        </label>
        {lookupState === 'loading' && (
          <p className="inline-flex items-center gap-1.5 text-[11px] text-[#475467]" role="status">
            <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />Checking saved contact details...
          </p>
        )}
        {lookupState === 'found' && (
          <p className="inline-flex items-center gap-1.5 rounded-md bg-[#E6F4EE] px-2.5 py-1 text-[11px] font-medium text-[#00473D]" role="status">
            <Sparkles className="h-3 w-3 shrink-0" aria-hidden="true" />
            Welcome back! Existing contact details autofilled — edit any field below to update your record.
          </p>
        )}
      </div>

      <label className="text-xs font-medium text-[#101828]">
        Full Name *
        <input required minLength={2} value={customerName} onChange={(e) => setCustomerName(e.target.value)} placeholder="Your full name" className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm" />
      </label>

      <label className="text-xs font-medium text-[#101828]">
        <span className="inline-flex items-center gap-1">
          <Mail className="h-3.5 w-3.5 text-[#006B5C]" aria-hidden="true" />
          Email Address *
        </span>
        <input required type="email" value={customerEmail} onChange={(e) => setCustomerEmail(e.target.value)} placeholder="you@example.com" className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm" />
      </label>

      <label className="text-xs font-medium text-[#101828] sm:col-span-2">
        <span className="inline-flex items-center gap-1">
          <Building2 className="h-3.5 w-3.5 text-[#006B5C]" aria-hidden="true" />
          Company / Organization (optional)
        </span>
        <input maxLength={160} value={customerCompany} onChange={(e) => setCustomerCompany(e.target.value)} placeholder="Company name (saved to contact profile)" className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm" />
      </label>

      <label className="text-xs font-medium text-[#101828] sm:col-span-2">
        Notes / Purpose (optional)
        <input maxLength={500} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Any special request or topic" className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm" />
      </label>

      {(() => {
        const curSvc = services.find((s) => s.id === serviceId);
        const isPaidSvc = curSvc && Number(curSvc.price_minor) > 0 && curSvc.payment_mode !== 'none' && curSvc.payment_mode !== 'pay_later';
        if (!isPaidSvc || paymentOptions.length === 0) return null;
        const activeOpt = paymentOptions.find((o) => o.connectionId === selectedConnId) ?? paymentOptions[0];
        return (
          <div className="sm:col-span-2 space-y-2 rounded-xl border border-[#009F88]/30 bg-[#E6F4EE]/30 p-3 text-xs">
            <p className="font-bold text-[#00473D]">Payment Method ({formatMinor(Number(curSvc.price_minor), curSvc.currency)})</p>
            <select
              aria-label="Select payment gateway"
              value={selectedConnId}
              onChange={(e) => setSelectedConnId(e.target.value)}
              className="w-full rounded-md border border-border bg-background px-3 py-2 text-sm"
            >
              {paymentOptions.map((po) => (
                <option key={po.connectionId} value={po.connectionId}>
                  {po.label} ({po.isOffline ? 'Manual Verify' : po.environment})
                </option>
              ))}
            </select>
            {activeOpt?.isOffline && (
              <div className="space-y-2 pt-1">
                <PaymentMethodDetails
                  provider={activeOpt.provider}
                  publicConfig={activeOpt.publicConfig}
                  totalMinor={Number(curSvc.price_minor)}
                  currency={curSvc.currency}
                  formattedAmount={formatMinor(Number(curSvc.price_minor), curSvc.currency)}
                  referenceNote={curSvc.name}
                />
                <input
                  value={offlineRefNote}
                  onChange={(e) => setOfflineRefNote(e.target.value)}
                  placeholder="Optional UTR / payment reference if already paid"
                  className="w-full rounded-md border border-border bg-background px-3 py-2 text-xs"
                />
              </div>
            )}
          </div>
        );
      })()}

      {message && (
        <div role="status" className={`sm:col-span-2 space-y-2 rounded-xl px-4 py-3 text-sm ${message.kind === 'ok' ? 'bg-[#E6F4EE] text-[#00382E]' : 'bg-[#FFEDE9] text-[#5D1807]'}`}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 font-semibold">
              {message.kind === 'ok' ? <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" /> : <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />}
              <span>{message.text}</span>
            </div>
            {message.kind === 'ok' && (message.waShareUrl || message.trackingUrl || message.checkoutUrl) && (
              <div className="flex flex-wrap gap-2">
                {message.checkoutUrl && (
                  <a href={message.checkoutUrl} className="inline-flex items-center gap-1 rounded-md bg-[#101828] px-3 py-1.5 text-xs font-semibold text-white">
                    Pay Now
                  </a>
                )}
                {message.trackingUrl && (
                  <a href={message.trackingUrl} className="inline-flex items-center gap-1 rounded-md border border-[#006B5C]/40 bg-white px-3 py-1.5 text-xs font-semibold text-[#00382E]">
                    Track / Manage Booking
                  </a>
                )}
                {message.waShareUrl && (
                  <a
                    href={message.waShareUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 rounded-md bg-[#006B5C] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#00584B]"
                  >
                    <MessageCircle className="h-3.5 w-3.5" aria-hidden="true" />Share Confirmation on WhatsApp
                  </a>
                )}
              </div>
            )}
          </div>
          {message.kind === 'ok' && message.offlineOpt && (message.offlineAmountMinor ?? 0) > 0 && (
            <PaymentMethodDetails
              provider={message.offlineOpt.provider}
              publicConfig={message.offlineOpt.publicConfig}
              totalMinor={message.offlineAmountMinor!}
              currency={message.offlineCurrency || 'INR'}
              formattedAmount={formatMinor(message.offlineAmountMinor!, message.offlineCurrency || 'INR')}
              referenceNote="Booking Payment"
            />
          )}
          {message.details && message.details.length > 0 && (
            <div className="flex flex-wrap gap-1.5 text-xs">
              {message.details.map((d) => (
                <span key={d} className="rounded bg-white/80 px-2 py-0.5 font-mono text-[#00382E]">{d}</span>
              ))}
            </div>
          )}
          {message.kind === 'ok' && (
            <p className="text-[11px] opacity-85">
              Confirmation delivery — Email: <strong>{message.emailStatus ?? 'queued'}</strong> · WhatsApp API: <strong>{message.waStatus === 'sent' ? 'sent' : 'ready via WhatsApp share button'}</strong>
            </p>
          )}
        </div>
      )}

      <div className="sm:col-span-2 flex flex-wrap items-center justify-between gap-2 pt-2">
        <span className="inline-flex items-center gap-1.5 text-xs text-[#005144]">
          <ShieldCheck className="h-4 w-4" aria-hidden="true" />
          1 seat per booking · atomic PostgreSQL double-booking guard
        </span>
        <button
          type="submit"
          disabled={submitting || !selectedSlotIso || (allCandidateResources.length > 0 && !resourceId)}
          className="rounded-lg bg-[#006B5C] px-5 py-2.5 text-sm font-semibold text-white hover:bg-[#00584B] disabled:opacity-60"
        >
          {submitting ? 'Reserving...' : 'Confirm Booking'}
        </button>
      </div>
    </form>
  );
}
