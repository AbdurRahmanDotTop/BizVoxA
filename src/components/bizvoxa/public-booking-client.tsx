'use client';

import { useEffect, useState } from 'react';
import { CalendarDays, CheckCircle2, MessageCircle, ShieldCheck } from 'lucide-react';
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

interface BusinessMeta {
  name: string;
  slug: string;
  timezone?: string;
  bookingConfig?: BookingPageConfig;
  whatsappNumber?: string;
  waBookingUrl?: string | null;
}

export function PublicBookingClient({ slug }: { slug: string }) {
  const { formatMinor } = useGlobalConfig();
  const [loading, setLoading] = useState(true);
  const [notFound, setNotFound] = useState(false);
  const [business, setBusiness] = useState<BusinessMeta | null>(null);
  const [services, setServices] = useState<LiveService[]>([]);
  const [resources, setResources] = useState<LiveResource[]>([]);
  const [kindFilter, setKindFilter] = useState<'all' | BookingKind>('all');

  const [serviceId, setServiceId] = useState('');
  const [resourceId, setResourceId] = useState('');
  const [customerName, setCustomerName] = useState('');
  const [customerPhone, setCustomerPhone] = useState('');
  const [startsAtLocal, setStartsAtLocal] = useState('');
  const [message, setMessage] = useState<{
    kind: 'ok' | 'err';
    text: string;
    waShareUrl?: string | null;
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
            resources?: LiveResource[];
          };
          if (!data.found) {
            setNotFound(true);
            return;
          }
          setBusiness(data.business ?? { name: slug, slug });
          const svcList = data.services ?? [];
          setServices(svcList);
          setResources(data.resources ?? []);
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

  const cfg = business?.bookingConfig;
  const hasAppointments = services.some((s) => (s.booking_kind ?? 'appointment') === 'appointment');
  const hasMeetings = services.some((s) => (s.booking_kind ?? 'appointment') === 'meeting');
  const filteredServices =
    kindFilter === 'all' ? services : services.filter((s) => (s.booking_kind ?? 'appointment') === kindFilter);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setMessage(null);
    setSubmitting(true);
    try {
      const startsAtIso = new Date(startsAtLocal).toISOString();
      const res = await fetch(`/api/public/book/${encodeURIComponent(slug)}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          serviceId,
          resourceId: resourceId || undefined,
          customerName,
          customerPhone,
          startsAtIso,
          quantity: 1,
        }),
      });
      const body = (await res.json().catch(() => ({}))) as {
        error?: string;
        confirmationMessage?: string;
        whatsappShareUrl?: string;
        data?: { id: string; status: string; service_name?: string; booking_kind?: string };
      };
      if (!res.ok) {
        setMessage({ kind: 'err', text: body.error ?? 'Could not reserve slot.' });
        return;
      }
      setMessage({
        kind: 'ok',
        text: `${body.data?.booking_kind === 'meeting' ? 'Meeting' : 'Appointment'} ${body.data?.status ?? 'created'} (Ref: ${body.data?.id.slice(0, 8).toUpperCase()}). ${body.confirmationMessage ?? ''}`,
        waShareUrl: body.whatsappShareUrl ?? null,
      });
    } catch {
      setMessage({ kind: 'err', text: 'Invalid date/time or network error.' });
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

  return (
    <form onSubmit={(e) => void handleSubmit(e)} className="grid gap-4 rounded-2xl border border-border bg-card p-6 shadow-sm sm:grid-cols-2">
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
        Select Appointment / Meeting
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

      {resources.length > 0 && (
        <label className="text-xs font-medium text-[#101828]">
          Seat / Room / Resource
          <select value={resourceId} onChange={(e) => setResourceId(e.target.value)} className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm">
            <option value="">Any available</option>
            {resources.map((r) => <option key={r.id} value={r.id}>{r.name} ({r.kind})</option>)}
          </select>
        </label>
      )}

      <label className="text-xs font-medium text-[#101828]">
        Preferred Date &amp; Time ({business?.timezone ?? 'Asia/Kolkata'})
        <input required type="datetime-local" value={startsAtLocal} onChange={(e) => setStartsAtLocal(e.target.value)} className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm" />
      </label>

      <label className="text-xs font-medium text-[#101828]">
        Full Name
        <input required minLength={2} value={customerName} onChange={(e) => setCustomerName(e.target.value)} placeholder="Your name" className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm" />
      </label>

      <label className="text-xs font-medium text-[#101828]">
        WhatsApp Phone (+91...)
        <input required minLength={7} value={customerPhone} onChange={(e) => setCustomerPhone(e.target.value)} placeholder="+91 9876543210" className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm" />
      </label>

      {message && (
        <div role="status" className={`sm:col-span-2 flex flex-wrap items-center justify-between gap-3 rounded-lg px-4 py-3 text-sm ${message.kind === 'ok' ? 'bg-[#E6F4EE] text-[#00382E]' : 'bg-[#FFEDE9] text-[#5D1807]'}`}>
          <div className="flex items-center gap-2">
            {message.kind === 'ok' && <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />}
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
      )}

      <div className="sm:col-span-2 flex flex-wrap items-center justify-between gap-2 pt-2">
        <span className="inline-flex items-center gap-1.5 text-xs text-[#005144]">
          <ShieldCheck className="h-4 w-4" aria-hidden="true" />
          Atomic PostgreSQL hold protection (no double booking)
        </span>
        <button type="submit" disabled={submitting} className="rounded-lg bg-[#006B5C] px-5 py-2.5 text-sm font-semibold text-white hover:bg-[#00584B] disabled:opacity-60">
          {submitting ? 'Reserving...' : 'Reserve Slot'}
        </button>
      </div>
    </form>
  );
}
