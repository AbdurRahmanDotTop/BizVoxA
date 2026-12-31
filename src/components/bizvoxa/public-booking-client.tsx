'use client';

import { useEffect, useState } from 'react';
import { CalendarDays, CheckCircle2, ShieldCheck } from 'lucide-react';
import { BookingQrPreview } from './booking-qr-preview';
import { useGlobalConfig } from './global-config-provider';

interface LiveService {
  id: string;
  name: string;
  description: string;
  price_minor: number;
  currency: string;
  duration_minutes: number;
  payment_mode: string;
}

interface LiveResource {
  id: string;
  name: string;
  kind: string;
  capacity: number;
}

export function PublicBookingClient({ slug }: { slug: string }) {
  const { formatMinor } = useGlobalConfig();
  const [loading, setLoading] = useState(true);
  const [businessName, setBusinessName] = useState<string | null>(null);
  const [services, setServices] = useState<LiveService[]>([]);
  const [resources, setResources] = useState<LiveResource[]>([]);

  const [serviceId, setServiceId] = useState('');
  const [resourceId, setResourceId] = useState('');
  const [customerName, setCustomerName] = useState('');
  const [customerPhone, setCustomerPhone] = useState('');
  const [startsAtLocal, setStartsAtLocal] = useState('');
  const [message, setMessage] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    let cancelled = false;
    async function init() {
      try {
        const res = await fetch(`/api/public/book/${encodeURIComponent(slug)}`, { cache: 'no-store' });
        if (!cancelled && res.ok) {
          const data = (await res.json()) as {
            found: boolean;
            business?: { name: string };
            services?: LiveService[];
            resources?: LiveResource[];
          };
          if (data.found) {
            setBusinessName(data.business?.name ?? slug);
            setServices(data.services ?? []);
            setResources(data.resources ?? []);
            if (data.services?.[0]) setServiceId(data.services[0].id);
          }
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    void init();
    return () => { cancelled = true; };
  }, [slug]);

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
      const body = (await res.json().catch(() => ({}))) as { error?: string; data?: { id: string; status: string } };
      if (!res.ok) {
        setMessage({ kind: 'err', text: body.error ?? 'Could not reserve slot.' });
        return;
      }
      setMessage({
        kind: 'ok',
        text: `Booking ${body.data?.status ?? 'created'} (ref ${body.data?.id.slice(0, 8)}). Slot is protected atomically against double-booking.`,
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

  if (services.length === 0) {
    return (
      <div className="space-y-4">
        <p className="rounded-lg border border-border bg-muted/40 px-4 py-3 text-sm text-muted-foreground">
          {businessName
            ? `${businessName} has not published active booking services yet. Showing illustrative seat-hold preview below.`
            : `No active public services found for "${slug}" yet. Showing illustrative seat-hold preview below.`}
        </p>
        <BookingQrPreview />
      </div>
    );
  }

  return (
    <form onSubmit={(e) => void handleSubmit(e)} className="grid gap-4 rounded-2xl border border-border bg-card p-6 shadow-sm sm:grid-cols-2">
      <div className="sm:col-span-2 flex items-center gap-2 border-b border-border pb-3">
        <CalendarDays className="h-5 w-5 text-[#006B5C]" aria-hidden="true" />
        <h2 className="text-base font-bold text-[#101828]">Book with {businessName ?? slug}</h2>
      </div>

      <label className="text-xs font-medium text-[#101828] sm:col-span-2">
        Select Service
        <select required value={serviceId} onChange={(e) => setServiceId(e.target.value)} className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm">
          {services.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name} ({s.duration_minutes} min · {s.price_minor === 0 ? 'Free' : formatMinor(s.price_minor, s.currency)})
            </option>
          ))}
        </select>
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
        Preferred Date &amp; Time (IST)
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
        <div role="status" className={`sm:col-span-2 flex items-center gap-2 rounded-lg px-4 py-2.5 text-sm ${message.kind === 'ok' ? 'bg-[#E6F4EE] text-[#00382E]' : 'bg-[#FFEDE9] text-[#5D1807]'}`}>
          {message.kind === 'ok' && <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />}
          <span>{message.text}</span>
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
