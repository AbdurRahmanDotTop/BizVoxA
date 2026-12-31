'use client';

import { useCallback, useEffect, useState } from 'react';
import { CalendarDays, CheckCircle2, Layers, RefreshCw, Users } from 'lucide-react';
import { BookingQrPreview } from '@/components/bizvoxa/booking-qr-preview';
import { StatusBadge } from '@/components/bizvoxa/status-badge';
import { useGlobalConfig } from '@/components/bizvoxa/global-config-provider';
import { CurrencySelector } from '@/components/bizvoxa/currency-selector';
import { toMinorUnits } from '@/lib/currency/global';

interface ServiceRow {
  id: string;
  name: string;
  price_minor: number;
  currency: string;
  duration_minutes: number;
  payment_mode: string;
  meeting_type: string;
}

interface ResourceRow {
  id: string;
  name: string;
  kind: string;
  capacity: number;
  is_active: boolean;
}

interface BookingRow {
  id: string;
  customer_name: string;
  customer_phone_e164: string;
  starts_at: string;
  status: string;
  price_minor: number;
  currency: string;
}

export function BookingsConsole() {
  const { currencies, defaultCurrency, selectedCurrency, formatMinor } = useGlobalConfig();
  const [services, setServices] = useState<ServiceRow[]>([]);
  const [resources, setResources] = useState<ResourceRow[]>([]);
  const [bookings, setBookings] = useState<BookingRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [feedback, setFeedback] = useState<string | null>(null);

  const [serviceName, setServiceName] = useState('');
  const [servicePriceInr, setServicePriceInr] = useState('500');
  const [serviceCurrency, setServiceCurrency] = useState(selectedCurrency || defaultCurrency);
  const [serviceDuration, setServiceDuration] = useState('30');
  const [servicePaymentMode, setServicePaymentMode] = useState('none');

  const [resourceName, setResourceName] = useState('');
  const [resourceKind, setResourceKind] = useState('seat');
  const [resourceCapacity, setResourceCapacity] = useState('1');

  const [flowJsonInput, setFlowJsonInput] = useState(
    JSON.stringify(
      {
        version: '3.0',
        screens: [
          {
            id: 'SERVICES',
            title: 'Choose Service',
            terminal: true,
            layout: { type: 'SingleColumnLayout', children: [{ type: 'TextHeading', text: 'Book Appointment' }] },
          },
        ],
      },
      null,
      2
    )
  );
  const [flowResult, setFlowResult] = useState<{ valid: boolean; errors: string[] } | null>(null);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setFeedback(null);
    try {
      const [sRes, rRes, bRes] = await Promise.all([
        fetch('/api/v1/services'),
        fetch('/api/v1/resources'),
        fetch('/api/v1/bookings'),
      ]);
      if (sRes.ok) setServices(((await sRes.json()) as { data?: ServiceRow[] }).data ?? []);
      if (rRes.ok) setResources(((await rRes.json()) as { data?: ResourceRow[] }).data ?? []);
      if (bRes.ok) setBookings(((await bRes.json()) as { data?: BookingRow[] }).data ?? []);
      if (!sRes.ok && !rRes.ok && !bRes.ok) {
        setFeedback('Live booking tables are awaiting migration 080 on your connected Supabase project.');
      }
    } catch {
      setFeedback('Unable to reach booking API endpoints.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    async function init() {
      try {
        const [sRes, rRes, bRes] = await Promise.all([
          fetch('/api/v1/services'),
          fetch('/api/v1/resources'),
          fetch('/api/v1/bookings'),
        ]);
        if (cancelled) return;
        if (sRes.ok) setServices(((await sRes.json()) as { data?: ServiceRow[] }).data ?? []);
        if (rRes.ok) setResources(((await rRes.json()) as { data?: ResourceRow[] }).data ?? []);
        if (bRes.ok) setBookings(((await bRes.json()) as { data?: BookingRow[] }).data ?? []);
        if (!sRes.ok && !rRes.ok && !bRes.ok) {
          setFeedback('Live booking tables are awaiting migration 080 on your connected Supabase project.');
        }
      } catch {
        if (!cancelled) setFeedback('Unable to reach booking API endpoints.');
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    void init();
    return () => {
      cancelled = true;
    };
  }, []);

  async function handleCreateService(e: React.FormEvent) {
    e.preventDefault();
    setFeedback(null);
    const res = await fetch('/api/v1/services', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: serviceName,
        priceMinor: Math.max(0, toMinorUnits(servicePriceInr || '0', serviceCurrency, currencies)),
        currency: serviceCurrency,
        durationMinutes: Number(serviceDuration || '30'),
        paymentMode: servicePaymentMode,
      }),
    });
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    if (!res.ok) {
      setFeedback(body.error ?? 'Could not create service.');
      return;
    }
    setServiceName('');
    setFeedback('Service created.');
    await loadAll();
  }

  async function handleCreateResource(e: React.FormEvent) {
    e.preventDefault();
    setFeedback(null);
    const res = await fetch('/api/v1/resources', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: resourceName,
        kind: resourceKind,
        capacity: Number(resourceCapacity || '1'),
      }),
    });
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    if (!res.ok) {
      setFeedback(body.error ?? 'Could not create resource.');
      return;
    }
    setResourceName('');
    setFeedback('Resource created.');
    await loadAll();
  }

  async function handleTransition(id: string, toStatus: string) {
    setFeedback(null);
    const res = await fetch(`/api/v1/bookings/${id}/transition`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ toStatus }),
    });
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    if (!res.ok) {
      setFeedback(body.error ?? 'Transition rejected.');
      return;
    }
    setFeedback(`Booking updated to ${toStatus}.`);
    await loadAll();
  }

  async function handleValidateFlow() {
    setFlowResult(null);
    let parsed: unknown;
    try {
      parsed = JSON.parse(flowJsonInput);
    } catch {
      setFlowResult({ valid: false, errors: ['Invalid JSON syntax.'] });
      return;
    }
    const res = await fetch('/api/whatsapp/flows/validate', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(parsed),
    });
    const data = (await res.json().catch(() => ({ valid: false, errors: ['Validation request failed.'] }))) as {
      valid: boolean;
      errors?: string[];
    };
    setFlowResult({ valid: Boolean(data.valid), errors: data.errors ?? [] });
  }

  return (
    <div className="space-y-6 p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-2xl font-bold text-foreground">Booking &amp; Resources</h1>
            <StatusBadge status="beta" />
          </div>
          <p className="mt-1 text-sm text-muted-foreground">
            Manage services, numbered seats/rooms, atomic holds (GiST double-booking guard), and Meta WhatsApp Flows.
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
            <Layers className="h-4 w-4 text-[#006B5C]" aria-hidden="true" />
            <h2 className="text-base font-semibold text-foreground">Services ({services.length})</h2>
          </div>
          <form onSubmit={(e) => void handleCreateService(e)} className="mt-4 grid gap-3 sm:grid-cols-2">
            <label className="text-xs font-medium text-foreground sm:col-span-2">
              Service name
              <input
                required
                minLength={2}
                value={serviceName}
                onChange={(e) => setServiceName(e.target.value)}
                placeholder="e.g. Dental Consultation"
                className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground"
              />
            </label>
            <label className="text-xs font-medium text-foreground">
              Price ({serviceCurrency})
              <input
                type="number"
                min={0}
                step="0.01"
                value={servicePriceInr}
                onChange={(e) => setServicePriceInr(e.target.value)}
                className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground"
              />
            </label>
            <label className="text-xs font-medium text-foreground">
              Currency
              <div className="mt-1">
                <CurrencySelector
                  value={serviceCurrency}
                  onChange={setServiceCurrency}
                  ariaLabel="Service currency"
                  className="w-full rounded-md border border-border bg-background px-3 py-2 font-mono text-sm text-foreground"
                />
              </div>
            </label>
            <label className="text-xs font-medium text-foreground">
              Duration (mins)
              <input
                type="number"
                min={5}
                max={1440}
                value={serviceDuration}
                onChange={(e) => setServiceDuration(e.target.value)}
                className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground"
              />
            </label>
            <label className="text-xs font-medium text-foreground">
              Payment mode
              <select
                value={servicePaymentMode}
                onChange={(e) => setServicePaymentMode(e.target.value)}
                className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground"
              >
                <option value="none">No payment</option>
                <option value="online_full">Online full prepay</option>
                <option value="deposit_fixed">Fixed deposit</option>
                <option value="deposit_percent">Percent deposit</option>
                <option value="offline_allowed">Offline allowed</option>
                <option value="pay_later">Pay later</option>
              </select>
            </label>
            <div className="flex items-end">
              <button
                type="submit"
                className="w-full rounded-md bg-[#006B5C] px-4 py-2 text-sm font-semibold text-white hover:opacity-95"
              >
                Add service
              </button>
            </div>
          </form>
          <ul className="mt-4 divide-y divide-border text-sm">
            {loading ? (
              <li className="py-3 text-muted-foreground">Loading services...</li>
            ) : services.length === 0 ? (
              <li className="py-3 text-muted-foreground">No services yet. Create one above once Supabase is connected.</li>
            ) : (
              services.map((s) => (
                <li key={s.id} className="flex items-center justify-between py-2.5">
                  <div>
                    <p className="font-medium text-foreground">{s.name}</p>
                    <p className="text-xs text-muted-foreground">
                      {s.duration_minutes} mins · {s.payment_mode}
                    </p>
                  </div>
                  <span className="font-mono text-xs text-foreground">
                    {formatMinor(s.price_minor, s.currency)}
                  </span>
                </li>
              ))
            )}
          </ul>
        </section>

        <section className="rounded-xl border border-border bg-card p-5">
          <div className="flex items-center gap-2">
            <Users className="h-4 w-4 text-[#006B5C]" aria-hidden="true" />
            <h2 className="text-base font-semibold text-foreground">Seats, Rooms &amp; Staff ({resources.length})</h2>
          </div>
          <form onSubmit={(e) => void handleCreateResource(e)} className="mt-4 grid gap-3 sm:grid-cols-3">
            <label className="text-xs font-medium text-foreground sm:col-span-3">
              Resource label
              <input
                required
                value={resourceName}
                onChange={(e) => setResourceName(e.target.value)}
                placeholder="e.g. Room A or Seat 12"
                className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground"
              />
            </label>
            <label className="text-xs font-medium text-foreground">
              Kind
              <select
                value={resourceKind}
                onChange={(e) => setResourceKind(e.target.value)}
                className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground"
              >
                <option value="seat">Seat</option>
                <option value="room">Room</option>
                <option value="desk">Desk</option>
                <option value="equipment">Equipment</option>
                <option value="vehicle">Vehicle</option>
                <option value="capacity_pool">Capacity pool</option>
              </select>
            </label>
            <label className="text-xs font-medium text-foreground">
              Capacity
              <input
                type="number"
                min={1}
                max={1000}
                value={resourceCapacity}
                onChange={(e) => setResourceCapacity(e.target.value)}
                className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground"
              />
            </label>
            <div className="flex items-end">
              <button
                type="submit"
                className="w-full rounded-md bg-[#006B5C] px-4 py-2 text-sm font-semibold text-white hover:opacity-95"
              >
                Add resource
              </button>
            </div>
          </form>
          <ul className="mt-4 divide-y divide-border text-sm">
            {resources.length === 0 ? (
              <li className="py-3 text-muted-foreground">No seats or rooms configured yet.</li>
            ) : (
              resources.map((r) => (
                <li key={r.id} className="flex items-center justify-between py-2.5">
                  <span className="font-medium text-foreground">{r.name}</span>
                  <span className="font-mono text-xs text-muted-foreground">
                    {r.kind} · cap {r.capacity}
                  </span>
                </li>
              ))
            )}
          </ul>
        </section>
      </div>

      <section className="rounded-xl border border-border bg-card p-5">
        <div className="flex items-center gap-2">
          <CalendarDays className="h-4 w-4 text-[#006B5C]" aria-hidden="true" />
          <h2 className="text-base font-semibold text-foreground">Upcoming Bookings ({bookings.length})</h2>
        </div>
        <div className="mt-3 overflow-x-auto" tabIndex={0} aria-label="Upcoming bookings table">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-border text-xs uppercase text-muted-foreground">
              <tr>
                <th className="py-2 pr-4">Customer</th>
                <th className="py-2 pr-4">Start (UTC)</th>
                <th className="py-2 pr-4">Status</th>
                <th className="py-2 pr-4">Amount</th>
                <th className="py-2">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {bookings.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-4 text-muted-foreground">
                    No bookings found. Atomic holds created via POST /api/v1/bookings appear here.
                  </td>
                </tr>
              ) : (
                bookings.map((b) => (
                  <tr key={b.id}>
                    <td className="py-2.5 pr-4">
                      <p className="font-medium text-foreground">{b.customer_name}</p>
                      <p className="font-mono text-xs text-muted-foreground">{b.customer_phone_e164}</p>
                    </td>
                    <td className="py-2.5 pr-4 font-mono text-xs text-foreground">{b.starts_at}</td>
                    <td className="py-2.5 pr-4 font-mono text-xs text-foreground">{b.status}</td>
                    <td className="py-2.5 pr-4 font-mono text-xs text-foreground">
                      {formatMinor(b.price_minor, b.currency)}
                    </td>
                    <td className="flex flex-wrap gap-1.5 py-2.5">
                      <button
                        type="button"
                        onClick={() => void handleTransition(b.id, 'confirmed')}
                        className="rounded border border-border px-2 py-1 text-xs hover:bg-muted"
                      >
                        Confirm
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleTransition(b.id, 'checked_in')}
                        className="rounded border border-border px-2 py-1 text-xs hover:bg-muted"
                      >
                        Check in
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleTransition(b.id, 'cancelled')}
                        className="rounded border border-border px-2 py-1 text-xs hover:bg-muted"
                      >
                        Cancel
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>

      <BookingQrPreview />

      <section className="rounded-xl border border-border bg-card p-6">
        <div className="flex items-center gap-2">
          <CheckCircle2 className="h-4 w-4 text-[#006B5C]" aria-hidden="true" />
          <h2 className="text-base font-bold text-foreground">Meta WhatsApp Flows Validator &amp; Endpoint</h2>
        </div>
        <p className="mt-1 text-sm text-muted-foreground">
          Encrypted RSA-OAEP + AES-128-GCM data-exchange handler lives at{' '}
          <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs">/api/whatsapp/flows/data-exchange</code>.
          Validate your Flow JSON v3.0+ schema locally before uploading to Meta Flow Manager.
        </p>
        <label className="mt-4 block text-xs font-medium text-foreground">
          Flow JSON payload
          <textarea
            rows={8}
            value={flowJsonInput}
            onChange={(e) => setFlowJsonInput(e.target.value)}
            className="mt-1 w-full rounded-md border border-border bg-background p-3 font-mono text-xs text-foreground"
          />
        </label>
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={() => void handleValidateFlow()}
            className="rounded-md bg-[#006B5C] px-4 py-2 text-sm font-semibold text-white hover:opacity-95"
          >
            Validate Flow JSON
          </button>
          {flowResult && (
            <span className="text-sm font-medium text-foreground">
              {flowResult.valid
                ? 'Valid Flow JSON schema.'
                : `Validation failed: ${flowResult.errors.join(' | ')}`}
            </span>
          )}
        </div>
      </section>
    </div>
  );
}
