'use client';

import { useState } from 'react';
import { CalendarDays, CheckCircle2, ExternalLink, QrCode, ShieldCheck } from 'lucide-react';

const SEATS = [
  { id: 'S1', label: 'Seat 1', state: 'available' as const },
  { id: 'S2', label: 'Seat 2', state: 'available' as const },
  { id: 'S3', label: 'Seat 3', state: 'held' as const },
  { id: 'S4', label: 'Seat 4', state: 'booked' as const },
];

/**
 * Interactive illustrative preview for Conversation -> Seat Hold -> Payment Link & QR.
 * Always explicitly labeled "Illustrative" and uses `pay.example/...` (never fake live links).
 */
export function BookingQrPreview() {
  const [selectedSeat, setSelectedSeat] = useState<string>('S1');

  return (
    <div className="rounded-2xl border border-border bg-card p-5 shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-3">
        <div className="flex items-center gap-2">
          <CalendarDays className="h-4 w-4 text-[#008673]" aria-hidden="true" />
          <span className="text-sm font-bold text-[#101828]">
            WhatsApp Booking → Seat Hold → Payment Link & QR
          </span>
        </div>
        <span className="rounded-full bg-[#EFF0FF] px-2.5 py-0.5 text-[11px] font-semibold text-[#1953D5]">
          Illustrative sample
        </span>
      </div>

      <div className="mt-4 grid gap-4 md:grid-cols-2">
        <div className="rounded-xl border border-border bg-background p-4">
          <p className="text-xs font-semibold text-[#475467]">
            1. Select an available seat (IST · Asia/Kolkata)
          </p>
          <div className="mt-3 grid grid-cols-2 gap-2" role="radiogroup" aria-label="Illustrative seats">
            {SEATS.map((seat) => {
              const disabled = seat.state !== 'available';
              const active = selectedSeat === seat.id;
              return (
                <button
                  key={seat.id}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  disabled={disabled}
                  onClick={() => setSelectedSeat(seat.id)}
                  className={`rounded-lg border px-3 py-2 text-left text-xs font-semibold transition focus-visible:outline-2 focus-visible:outline-[#008673] ${
                    active
                      ? 'border-[#008673] bg-[#E6F4EE] text-[#00382E]'
                      : disabled
                        ? 'cursor-not-allowed border-border bg-muted text-[#667085] line-through'
                        : 'border-border bg-card text-[#101828] hover:border-[#008673]/50'
                  }`}
                >
                  <span>{seat.label}</span>
                  <span className="block text-[10px] font-medium capitalize no-underline">
                    {seat.state === 'held' ? 'Temporary hold' : seat.state}
                  </span>
                </button>
              );
            })}
          </div>
          <p className="mt-3 flex items-center gap-1.5 text-[11px] text-[#005144]">
            <ShieldCheck className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            Protected by PostgreSQL atomic range exclusion constraints.
          </p>
        </div>

        <div className="rounded-xl border border-border bg-[#0B1220] p-4 text-[#F5F8FC]">
          <div className="flex items-center justify-between text-xs text-[#A7B2C2]">
            <span>2. Payment prompt sent on WhatsApp</span>
            <span className="font-mono">Illustrative</span>
          </div>
          <div className="mt-3 flex items-center gap-4">
            <div className="flex h-20 w-20 shrink-0 items-center justify-center rounded-lg bg-white text-[#101828]">
              <QrCode className="h-14 w-14" aria-label="Illustrative dynamic payment QR placeholder" />
            </div>
            <div className="space-y-1 text-xs">
              <p className="font-semibold">Consultation · {selectedSeat}</p>
              <p className="font-mono text-[#00BFA6]">Sample fee: ₹1,200.00 (illustrative)</p>
              <p className="flex items-center gap-1 text-[#A7B2C2]">
                <ExternalLink className="h-3 w-3" aria-hidden="true" />
                <span className="font-mono">https://pay.example/bvx-demo-4082</span>
              </p>
            </div>
          </div>
          <p className="mt-3 flex items-center gap-1.5 text-[11px] text-[#A7B2C2]">
            <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[#00BFA6]" aria-hidden="true" />
            Includes same-device link fallback; confirmed only via verified gateway webhook.
          </p>
        </div>
      </div>
    </div>
  );
}
