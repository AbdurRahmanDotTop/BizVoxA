import { CalendarDays, Clock, Layers, ShieldCheck, Users } from 'lucide-react';
import { BookingQrPreview } from '@/components/bizvoxa/booking-qr-preview';
import { StatusBadge } from '@/components/bizvoxa/status-badge';

export default function BookingsDashboardPage() {
  return (
    <div className="space-y-6 p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-2xl font-bold text-foreground">Booking &amp; Resources</h1>
            <StatusBadge status="beta" />
          </div>
          <p className="mt-1 text-sm text-muted-foreground">
            Manage services, numbered seats/rooms, staff schedules, atomic temporary holds, and Meta WhatsApp Flows.
          </p>
        </div>
        <span className="inline-flex items-center gap-1.5 rounded-full border border-border bg-card px-3 py-1 text-xs font-medium text-muted-foreground">
          <ShieldCheck className="h-3.5 w-3.5 text-[#008673]" />
          PostgreSQL GiST double-booking guard
        </span>
      </div>

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {[
          { label: 'Active Services', desc: 'Backed by /api/v1/services', icon: Layers },
          { label: 'Seats / Rooms / Staff', desc: 'Backed by /api/v1/resources', icon: Users },
          { label: 'Upcoming Bookings', desc: '14-state machine (/api/v1/bookings)', icon: CalendarDays },
          { label: 'Temporary Holds TTL', desc: 'Auto-released via cron reaper', icon: Clock },
        ].map((card) => (
          <div key={card.label} className="rounded-xl border border-border bg-card p-5">
            <card.icon className="h-4 w-4 text-[#008673]" aria-hidden="true" />
            <p className="mt-3 text-sm font-semibold text-foreground">{card.label}</p>
            <p className="mt-1 text-xs text-muted-foreground">{card.desc}</p>
          </div>
        ))}
      </div>

      <BookingQrPreview />

      <section className="rounded-xl border border-border bg-card p-6">
        <h2 className="text-base font-bold text-foreground">WhatsApp Flows Endpoint</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          Encrypted RSA-OAEP + AES-128-GCM data-exchange handler is ready at{' '}
          <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs">/api/whatsapp/flows/data-exchange</code>.
          Upload your Flow public key in Meta Manager and set <code className="font-mono text-xs">META_FLOWS_PRIVATE_KEY_PEM</code> in your deployment secret store.
        </p>
      </section>
    </div>
  );
}
