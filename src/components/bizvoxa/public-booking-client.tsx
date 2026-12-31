'use client';

import { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  CalendarDays,
  CheckCircle2,
  Clock,
  Mail,
  MessageCircle,
  RefreshCw,
  ShieldCheck,
  UserCheck,
} from 'lucide-react';
import { useGlobalConfig } from './global-config-provider';
import type { BookingKind, BookingPageConfig } from '@/lib/booking/share';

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
  const [quantity, setQuantity] = useState(1);

  const [availLoading, setAvailLoading] = useState(false);
  const [availability, setAvailability] = useState<AvailabilityResponse | null>(null);
  const [availError, setAvailError] = useState<string | null>(null);

  const [selectedSlotIso, setSelectedSlotIso] = useState('');
  const [resourceId, setResourceId] = useState('');
  const [staffId, setStaffId] = useState('');
  const [customerName, setCustomerName] = useState('');
  const [customerPhone, setCustomerPhone] = useState('');
  const [customerEmail, setCustomerEmail] = useState('');
  const [notes, setNotes] = useState('');

  const [message, setMessage] = useState<{
    kind: 'ok' | 'err';
    text: string;
    waShareUrl?: string | null;
    emailStatus?: string | null;
    waStatus?: string | null;
    details?: string[];
  } | null>(null);
  const [submitting, setSubmitting] = useState(false);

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
          };
          if (!data.found) {
            setNotFound(true);
            return;
          }
          setBusiness(data.business ?? { name: slug, slug });
          const svcList = data.services ?? [];
          setServices(svcList);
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
        quantity: String(quantity),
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
        setSelectedSlotIso(data.slots[0].startsAtIso);
      }
    } catch {
      setAvailError('Network error while checking availability.');
      setAvailability(null);
    } finally {
      setAvailLoading(false);
    }
  }, [slug, serviceId, selectedDate, quantity]);

  useEffect(() => {
    if (serviceId && selectedDate) {
      void fetchAvailability();
    }
  }, [serviceId, selectedDate, quantity, fetchAvailability]);

  const activeSlot = availability?.slots.find((s) => s.startsAtIso === selectedSlotIso) ?? null;
  const availableResources = activeSlot
    ? (availability?.resources ?? []).filter((r) => activeSlot.availableResourceIds.includes(r.id))
    : [];
  const availableStaff = activeSlot
    ? (availability?.staff ?? []).filter((s) => activeSlot.availableStaffIds.includes(s.id))
    : [];

  // Keep selected resource/staff valid when slot changes
  useEffect(() => {
    if (!activeSlot) return;
    if (resourceId && !activeSlot.availableResourceIds.includes(resourceId)) setResourceId('');
    if (staffId && !activeSlot.availableStaffIds.includes(staffId)) setStaffId('');
  }, [activeSlot, resourceId, staffId]);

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
          notes: notes || undefined,
          startsAtIso: selectedSlotIso,
          quantity,
        }),
      });
      const body = (await res.json().catch(() => ({}))) as {
        error?: string;
        confirmationMessage?: string;
        whatsappShareUrl?: string;
        notifications?: { email?: string; whatsapp?: string };
        data?: {
          id: string;
          status: string;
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

      setMessage({
        kind: 'ok',
        text: `${body.data?.booking_kind === 'meeting' ? 'Meeting' : 'Appointment'} ${body.data?.status ?? 'created'}! ${body.confirmationMessage ?? ''}`,
        waShareUrl: body.whatsappShareUrl ?? null,
        emailStatus: body.notifications?.email ?? null,
        waStatus: body.notifications?.whatsapp ?? null,
        details,
      });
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
  const selectedResource = availableResources.find((r) => r.id === resourceId);
  const tzLabel = availability?.timeZone || business?.timezone || 'Asia/Kolkata';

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

      <div className="flex items-end gap-2">
        <label className="flex-1 text-xs font-medium text-[#101828]">
          Seats / Quantity
          <input
            type="number"
            min={1}
            max={selectedResource?.kind === 'capacity_pool' ? selectedResource.capacity : 20}
            value={quantity}
            onChange={(e) => setQuantity(Math.max(1, Number(e.target.value) || 1))}
            className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm"
          />
        </label>
        <button
          type="button"
          onClick={() => void fetchAvailability()}
          aria-label="Refresh available slots"
          className="inline-flex h-[38px] items-center justify-center rounded-md border border-border bg-background px-3 text-xs font-semibold text-[#101828] hover:bg-muted"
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

      {/* Only resources FREE for the selected time slot */}
      {availableResources.length > 0 && (
        <label className="text-xs font-medium text-[#101828]">
          Available Seat / Room
          <select value={resourceId} onChange={(e) => setResourceId(e.target.value)} className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm">
            <option value="">Any available ({availableResources.length} free)</option>
            {availableResources.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name} ({r.kind}{r.kind === 'capacity_pool' ? ` · cap ${r.capacity}` : ''})
              </option>
            ))}
          </select>
        </label>
      )}

      {/* Only staff FREE for the selected time slot */}
      {availableStaff.length > 0 && (
        <label className="text-xs font-medium text-[#101828]">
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

      {/* Mandatory Customer Details */}
      <label className="text-xs font-medium text-[#101828]">
        Full Name *
        <input required minLength={2} value={customerName} onChange={(e) => setCustomerName(e.target.value)} placeholder="Your full name" className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm" />
      </label>

      <label className="text-xs font-medium text-[#101828]">
        Phone / WhatsApp Number *
        <input required minLength={7} type="tel" value={customerPhone} onChange={(e) => setCustomerPhone(e.target.value)} placeholder="+91 9876543210" className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm" />
      </label>

      <label className="text-xs font-medium text-[#101828] sm:col-span-2">
        <span className="inline-flex items-center gap-1">
          <Mail className="h-3.5 w-3.5 text-[#006B5C]" aria-hidden="true" />
          Email Address * <span className="font-normal text-[#475467]">(confirmation details will be sent here)</span>
        </span>
        <input required type="email" value={customerEmail} onChange={(e) => setCustomerEmail(e.target.value)} placeholder="you@example.com" className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm" />
      </label>

      <label className="text-xs font-medium text-[#101828] sm:col-span-2">
        Notes / Purpose (optional)
        <input maxLength={500} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Any special request or topic" className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm" />
      </label>

      {message && (
        <div role="status" className={`sm:col-span-2 space-y-2 rounded-xl px-4 py-3 text-sm ${message.kind === 'ok' ? 'bg-[#E6F4EE] text-[#00382E]' : 'bg-[#FFEDE9] text-[#5D1807]'}`}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 font-semibold">
              {message.kind === 'ok' ? <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" /> : <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />}
              <span>{message.text}</span>
            </div>
            {message.kind === 'ok' && message.waShareUrl && (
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
          Atomic PostgreSQL seat &amp; staff double-booking protection
        </span>
        <button type="submit" disabled={submitting || !selectedSlotIso} className="rounded-lg bg-[#006B5C] px-5 py-2.5 text-sm font-semibold text-white hover:bg-[#00584B] disabled:opacity-60">
          {submitting ? 'Reserving...' : 'Confirm Booking'}
        </button>
      </div>
    </form>
  );
}
