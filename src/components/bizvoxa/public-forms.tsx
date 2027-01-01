'use client';

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import Link from 'next/link';
import {
  AlertCircle,
  CalendarDays,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  Home,
  Loader2,
  RefreshCw,
} from 'lucide-react';
import { AdminModal } from '@/components/bizvoxa/super-admin/admin-ui';

interface ContactSuccessState {
  referenceCode: string;
  subject: string | null;
  email: string;
  message: string;
}

export function ContactForm() {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [company, setCompany] = useState('');
  const [subject, setSubject] = useState('');
  const [message, setMessage] = useState('');
  const [consent, setConsent] = useState(false);
  const [website, setWebsite] = useState('');

  const [status, setStatus] = useState<'idle' | 'submitting' | 'error'>('idle');
  const [errorText, setErrorText] = useState('');
  const [confirmation, setConfirmation] = useState<ContactSuccessState | null>(null);
  const inFlightRef = useRef(false);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    setStatus('submitting');
    setErrorText('');

    const submittedEmail = email.trim();
    const submittedSubject = subject.trim();

    try {
      const res = await fetch('/api/public/contact', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          name: name.trim(),
          email: submittedEmail,
          phone: phone.trim(),
          company: company.trim(),
          subject: submittedSubject,
          message: message.trim(),
          consent,
          website,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        message?: string;
        referenceCode?: string;
        referenceId?: string;
      };
      if (!res.ok) {
        // Strictly retain all entered values on any failure so user never loses work.
        setStatus('error');
        setErrorText(data.error ?? `Could not submit your inquiry (HTTP ${res.status}). Please try again.`);
        return;
      }

      // Clear all form fields strictly after confirmed 2xx persistence.
      setName('');
      setEmail('');
      setPhone('');
      setCompany('');
      setSubject('');
      setMessage('');
      setConsent(false);
      setWebsite('');
      setStatus('idle');
      setConfirmation({
        referenceCode: data.referenceCode ?? data.referenceId ?? 'BVX-INQ',
        subject: submittedSubject || null,
        email: submittedEmail,
        message:
          data.message ?? 'Thank you for reaching out. Our team has received your inquiry and will reply shortly.',
      });
    } catch {
      setStatus('error');
      setErrorText('Network error while submitting your inquiry. Your message has been kept — please try again.');
    } finally {
      inFlightRef.current = false;
    }
  }

  return (
    <>
      <form onSubmit={onSubmit} className="space-y-4 rounded-xl border border-border bg-card p-6 shadow-xs">
        <input
          type="text"
          name="website"
          value={website}
          onChange={(e) => setWebsite(e.target.value)}
          tabIndex={-1}
          autoComplete="off"
          className="hidden"
          aria-hidden="true"
        />
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label htmlFor="contact-name" className="block text-sm font-semibold text-[#101828]">
              Full name *
            </label>
            <input
              id="contact-name"
              name="name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              required
              minLength={2}
              maxLength={120}
              disabled={status === 'submitting'}
              placeholder="Your full name"
              className="mt-1 w-full rounded-lg border border-input bg-card px-3 py-2 text-sm text-[#101828] focus-visible:outline-2 focus-visible:outline-[#008673] disabled:opacity-60"
            />
          </div>
          <div>
            <label htmlFor="contact-email" className="block text-sm font-semibold text-[#101828]">
              Work email *
            </label>
            <input
              id="contact-email"
              name="email"
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              required
              maxLength={180}
              disabled={status === 'submitting'}
              placeholder="you@company.com"
              className="mt-1 w-full rounded-lg border border-input bg-card px-3 py-2 text-sm text-[#101828] focus-visible:outline-2 focus-visible:outline-[#008673] disabled:opacity-60"
            />
          </div>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label htmlFor="contact-phone" className="block text-sm font-semibold text-[#101828]">
              Phone / WhatsApp
            </label>
            <input
              id="contact-phone"
              name="phone"
              type="tel"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              maxLength={24}
              disabled={status === 'submitting'}
              placeholder="+91 98000 00000"
              className="mt-1 w-full rounded-lg border border-input bg-card px-3 py-2 text-sm text-[#101828] focus-visible:outline-2 focus-visible:outline-[#008673] disabled:opacity-60"
            />
          </div>
          <div>
            <label htmlFor="contact-company" className="block text-sm font-semibold text-[#101828]">
              Business / company
            </label>
            <input
              id="contact-company"
              name="company"
              value={company}
              onChange={(e) => setCompany(e.target.value)}
              maxLength={160}
              disabled={status === 'submitting'}
              placeholder="Company name"
              className="mt-1 w-full rounded-lg border border-input bg-card px-3 py-2 text-sm text-[#101828] focus-visible:outline-2 focus-visible:outline-[#008673] disabled:opacity-60"
            />
          </div>
        </div>
        <div>
          <label htmlFor="contact-subject" className="block text-sm font-semibold text-[#101828]">
            Subject
          </label>
          <input
            id="contact-subject"
            name="subject"
            value={subject}
            onChange={(e) => setSubject(e.target.value)}
            maxLength={160}
            disabled={status === 'submitting'}
            placeholder="e.g. WhatsApp Cloud API onboarding, Enterprise pricing, Support"
            className="mt-1 w-full rounded-lg border border-input bg-card px-3 py-2 text-sm text-[#101828] focus-visible:outline-2 focus-visible:outline-[#008673] disabled:opacity-60"
          />
        </div>
        <div>
          <label htmlFor="contact-message" className="block text-sm font-semibold text-[#101828]">
            How can we help? *
          </label>
          <textarea
            id="contact-message"
            name="message"
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            required
            minLength={10}
            maxLength={2000}
            rows={4}
            disabled={status === 'submitting'}
            placeholder="Share your requirements or question (at least 10 characters)..."
            className="mt-1 w-full rounded-lg border border-input bg-card px-3 py-2 text-sm text-[#101828] focus-visible:outline-2 focus-visible:outline-[#008673] disabled:opacity-60"
          />
        </div>
        <label className="flex items-start gap-2.5 text-xs text-[#475467]">
          <input
            type="checkbox"
            name="consent"
            checked={consent}
            onChange={(e) => setConsent(e.target.checked)}
            required
            disabled={status === 'submitting'}
            className="mt-0.5 h-4 w-4 accent-[#008673]"
          />
          <span>
            I agree to BizVoxa processing this inquiry under the{' '}
            <Link href="/privacy" className="font-semibold text-[#008673] underline">
              Privacy Policy
            </Link>{' '}
            (DPDP consent).
          </span>
        </label>

        {errorText && (
          <div
            role="alert"
            className="flex items-start gap-2 rounded-lg border border-[#BA1A1A]/30 bg-[#FFEDEA] p-3 text-xs font-medium text-[#410002]"
          >
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{errorText}</span>
          </div>
        )}

        <button
          type="submit"
          disabled={status === 'submitting'}
          aria-busy={status === 'submitting'}
          className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-[#006B5C] px-5 py-2.5 text-sm font-semibold text-white hover:bg-[#00584B] disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#006B5C] sm:w-auto"
        >
          {status === 'submitting' && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
          {status === 'submitting' ? 'Sending inquiry...' : 'Send inquiry'}
        </button>
      </form>

      <AdminModal
        open={Boolean(confirmation)}
        onClose={() => setConfirmation(null)}
        title="Inquiry Received"
        subtitle="We have logged your message and notified the BizVoxa team."
        icon={<CheckCircle2 className="h-5 w-5 text-[#006B5C]" aria-hidden="true" />}
        size="sm"
        footer={
          <>
            <button
              type="button"
              onClick={() => setConfirmation(null)}
              className="rounded-lg border border-border bg-card px-4 py-2 text-sm font-semibold text-foreground hover:bg-muted"
            >
              Close
            </button>
            <Link
              href="/"
              className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-[#006B5C] px-4 py-2 text-sm font-semibold text-white hover:bg-[#00584B]"
            >
              <Home className="h-4 w-4" aria-hidden="true" />
              Go to Homepage
            </Link>
          </>
        }
      >
        {confirmation && (
          <div className="space-y-4">
            <div className="rounded-xl border border-[#006B5C]/25 bg-[#E6F4EE] p-4 text-sm text-[#00382E]">
              <p className="font-medium">{confirmation.message}</p>
            </div>
            <dl className="divide-y divide-border rounded-xl border border-border bg-muted/30 text-xs sm:text-sm">
              <div className="flex items-center justify-between gap-3 px-4 py-2.5">
                <dt className="text-muted-foreground">Reference ID</dt>
                <dd className="font-mono font-bold text-[#006B5C]">{confirmation.referenceCode}</dd>
              </div>
              <div className="flex items-center justify-between gap-3 px-4 py-2.5">
                <dt className="text-muted-foreground">Reply email</dt>
                <dd className="truncate font-medium text-foreground">{confirmation.email}</dd>
              </div>
              {confirmation.subject && (
                <div className="flex items-center justify-between gap-3 px-4 py-2.5">
                  <dt className="text-muted-foreground">Subject</dt>
                  <dd className="truncate font-medium text-foreground">{confirmation.subject}</dd>
                </div>
              )}
            </dl>
          </div>
        )}
      </AdminModal>
    </>
  );
}

interface CalendarDaySummary {
  date: string;
  weekday: number;
  weekdayShort: string;
  isDateAvailable: boolean;
  reason: string | null;
  availableCount: number;
  totalCount: number;
}

interface ComputedSlot {
  start: string;
  end: string;
  label: string;
  status: 'available' | 'booked' | 'past' | 'blocked';
  bookedCount: number;
  remainingCapacity: number;
  maxCapacity: number;
  reason?: string;
}

interface AvailabilityResponse {
  ok: boolean;
  enabled: boolean;
  todayIso: string;
  maxDateIso: string;
  selectedDate: string;
  config: {
    timezone: string;
    slotDurationMinutes: number;
    bufferMinutes: number;
    capacityPerSlot: number;
    minNoticeMinutes: number;
    maxAdvanceDays: number;
  };
  calendar: CalendarDaySummary[];
  day: {
    date: string;
    weekdayShort: string;
    isDateAvailable: boolean;
    reason: string | null;
    slots: ComputedSlot[];
    availableCount: number;
    totalCount: number;
  };
  error?: string;
}

interface DemoConfirmationState {
  referenceCode: string;
  bookingDate: string;
  slotLabel: string;
  timezone: string;
  email: string;
  company: string;
  status: string;
  durationMinutes: number;
}

function formatReadableDate(dateIso: string): string {
  const [y, m, d] = dateIso.split('-').map(Number);
  if (!y || !m || !d) return dateIso;
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-IN', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

function monthKeyFromIso(dateIso: string): string {
  return dateIso.slice(0, 7);
}

function monthLabel(monthKey: string): string {
  const [y, m] = monthKey.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString('en-IN', {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

const WEEKDAY_HEADERS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;

export function BookDemoForm() {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [company, setCompany] = useState('');
  const [teamSize, setTeamSize] = useState('1-5');
  const [timezone, setTimezone] = useState('Asia/Kolkata');
  const [focus, setFocus] = useState('');
  const [consent, setConsent] = useState(false);
  const [website, setWebsite] = useState('');

  const [availability, setAvailability] = useState<AvailabilityResponse | null>(null);
  const [availLoading, setAvailLoading] = useState(true);
  const [availError, setAvailError] = useState('');
  const [selectedDate, setSelectedDate] = useState('');
  const [selectedSlot, setSelectedSlot] = useState('');
  const [activeMonth, setActiveMonth] = useState('');

  const [status, setStatus] = useState<'idle' | 'submitting' | 'error'>('idle');
  const [errorText, setErrorText] = useState('');
  const [confirmation, setConfirmation] = useState<DemoConfirmationState | null>(null);
  const inFlightRef = useRef(false);

  const loadAvailability = useCallback(async (dateOverride?: string) => {
    setAvailLoading(true);
    setAvailError('');
    try {
      const qs = dateOverride
        ? `?kind=book_demo&date=${encodeURIComponent(dateOverride)}`
        : '?kind=book_demo';
      const res = await fetch(`/api/public/book-demo/availability${qs}`, { cache: 'no-store' });
      const data = (await res.json().catch(() => ({}))) as AvailabilityResponse;
      if (!res.ok || !data.ok) {
        setAvailError(data.error ?? 'Could not load live demo availability. Please refresh.');
        return null;
      }
      setAvailability(data);
      const nextDate = dateOverride || data.selectedDate;
      setSelectedDate(nextDate);
      setActiveMonth((prev) => prev || monthKeyFromIso(nextDate));
      // Clear selected slot if it is no longer open
      setSelectedSlot((prev) => {
        if (!prev) return '';
        const hit = data.day.slots.find((s) => s.start === prev);
        return hit && hit.status === 'available' ? prev : '';
      });
      return data;
    } catch {
      setAvailError('Network error loading available dates and slots. Please retry.');
      return null;
    } finally {
      setAvailLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAvailability();
  }, [loadAvailability]);

  const calendarMap = useMemo(() => {
    const map = new Map<string, CalendarDaySummary>();
    for (const d of availability?.calendar ?? []) map.set(d.date, d);
    return map;
  }, [availability]);

  const availableMonths = useMemo(() => {
    const set = new Set<string>();
    for (const d of availability?.calendar ?? []) set.add(monthKeyFromIso(d.date));
    return Array.from(set).sort();
  }, [availability]);

  const monthCells = useMemo(() => {
    if (!activeMonth || !availability) return [];
    const [y, m] = activeMonth.split('-').map(Number);
    const firstWeekday = new Date(Date.UTC(y, m - 1, 1)).getUTCDay();
    const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
    const cells: Array<{ date: string | null; dayNum: number; summary?: CalendarDaySummary }> = [];
    for (let i = 0; i < firstWeekday; i++) {
      cells.push({ date: null, dayNum: 0 });
    }
    for (let d = 1; d <= daysInMonth; d++) {
      const iso = `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
      cells.push({ date: iso, dayNum: d, summary: calendarMap.get(iso) });
    }
    return cells;
  }, [activeMonth, availability, calendarMap]);

  const monthIdx = availableMonths.indexOf(activeMonth);
  const canPrevMonth = monthIdx > 0;
  const canNextMonth = monthIdx >= 0 && monthIdx < availableMonths.length - 1;

  async function handleSelectDate(dateIso: string) {
    setErrorText('');
    setSelectedDate(dateIso);
    setSelectedSlot('');
    await loadAvailability(dateIso);
  }

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (inFlightRef.current) return;
    if (!selectedDate) {
      setStatus('error');
      setErrorText('Please choose an available date from the calendar.');
      return;
    }
    if (!selectedSlot) {
      setStatus('error');
      setErrorText('Please choose an available time slot.');
      return;
    }

    inFlightRef.current = true;
    setStatus('submitting');
    setErrorText('');

    const submittedEmail = email.trim();
    const submittedCompany = company.trim();

    try {
      const res = await fetch('/api/public/book-demo', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          kind: 'book_demo',
          name: name.trim(),
          email: submittedEmail,
          phone: phone.trim(),
          company: submittedCompany,
          teamSize,
          preferredDate: selectedDate,
          slotStart: selectedSlot,
          timezone,
          focus: focus.trim(),
          consent,
          website,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        code?: string;
        referenceCode?: string;
        referenceId?: string;
        bookingDate?: string;
        slotLabel?: string;
        timezone?: string;
        status?: string;
        durationMinutes?: number;
      };

      if (!res.ok) {
        setStatus('error');
        setErrorText(data.error ?? `Could not book demo slot (HTTP ${res.status}).`);
        // On conflict or expiry, immediately refresh slots while keeping all entered details!
        if (res.status === 409 || data.code === 'SLOT_UNAVAILABLE' || data.code === 'SLOT_BLOCKED' || data.code === 'SLOT_EXPIRED') {
          setSelectedSlot('');
          await loadAvailability(selectedDate);
        }
        return;
      }

      // Reset form strictly after confirmed 2xx booking.
      setName('');
      setEmail('');
      setPhone('');
      setCompany('');
      setTeamSize('1-5');
      setFocus('');
      setConsent(false);
      setWebsite('');
      setSelectedSlot('');
      setStatus('idle');

      // Immediately refresh live availability so booked slot flips to disabled!
      void loadAvailability(selectedDate);

      setConfirmation({
        referenceCode: data.referenceCode ?? data.referenceId ?? 'BVX-DEMO',
        bookingDate: data.bookingDate ?? selectedDate,
        slotLabel: data.slotLabel ?? selectedSlot,
        timezone: data.timezone ?? availability?.config.timezone ?? 'Asia/Kolkata',
        email: submittedEmail,
        company: submittedCompany,
        status: data.status ?? 'scheduled',
        durationMinutes: data.durationMinutes ?? availability?.config.slotDurationMinutes ?? 30,
      });
    } catch {
      setStatus('error');
      setErrorText('Network error while reserving your slot. Your details have been kept — please retry.');
    } finally {
      inFlightRef.current = false;
    }
  }

  return (
    <>
      <form onSubmit={onSubmit} className="space-y-6 rounded-xl border border-border bg-card p-5 shadow-xs sm:p-6">
        <input
          type="text"
          name="website"
          value={website}
          onChange={(e) => setWebsite(e.target.value)}
          tabIndex={-1}
          autoComplete="off"
          className="hidden"
          aria-hidden="true"
        />

        {availability && !availability.enabled && (
          <div role="alert" className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-4 text-sm font-medium text-amber-950">
            Demo bookings are temporarily paused by the administrator. Please reach out via{' '}
            <Link href="/contact" className="font-semibold text-[#006B5C] underline">
              Contact Us
            </Link>
            .
          </div>
        )}

        {/* Step 1: Real-time Date & Slot Picker */}
        <section aria-label="Select available demo date and time slot" className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="flex items-center gap-2 text-base font-bold text-[#101828]">
                <CalendarDays className="h-4 w-4 text-[#006B5C]" aria-hidden="true" />
                1. Pick an available date &amp; time slot
              </h2>
              <p className="mt-0.5 text-xs text-[#475467]">
                {availability
                  ? `Showing live slots in ${availability.config.timezone} · ${availability.config.slotDurationMinutes}-minute walkthrough`
                  : 'Loading live schedule from BizVoxa...'}
              </p>
            </div>
            <button
              type="button"
              onClick={() => void loadAvailability(selectedDate || undefined)}
              disabled={availLoading}
              className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-background px-3 py-1.5 text-xs font-semibold text-[#101828] hover:bg-muted disabled:opacity-60"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${availLoading ? 'animate-spin' : ''}`} aria-hidden="true" />
              Refresh slots
            </button>
          </div>

          {availError && (
            <div role="alert" className="flex items-center gap-2 rounded-lg border border-[#BA1A1A]/30 bg-[#FFEDEA] p-3 text-xs font-medium text-[#410002]">
              <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{availError}</span>
            </div>
          )}

          <div className="grid gap-5 lg:grid-cols-12">
            {/* Mini interactive calendar */}
            <div className="rounded-xl border border-border bg-background p-4 lg:col-span-6">
              <div className="mb-3 flex items-center justify-between">
                <button
                  type="button"
                  disabled={!canPrevMonth || availLoading}
                  onClick={() => setActiveMonth(availableMonths[monthIdx - 1])}
                  aria-label="Previous month"
                  className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-border bg-card hover:bg-muted disabled:opacity-35"
                >
                  <ChevronLeft className="h-4 w-4" aria-hidden="true" />
                </button>
                <span className="text-sm font-bold text-[#101828]">
                  {activeMonth ? monthLabel(activeMonth) : 'Calendar'}
                </span>
                <button
                  type="button"
                  disabled={!canNextMonth || availLoading}
                  onClick={() => setActiveMonth(availableMonths[monthIdx + 1])}
                  aria-label="Next month"
                  className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-border bg-card hover:bg-muted disabled:opacity-35"
                >
                  <ChevronRight className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>

              <div className="grid grid-cols-7 gap-1 text-center text-[11px] font-semibold text-muted-foreground">
                {WEEKDAY_HEADERS.map((wd) => (
                  <div key={wd} className="py-1">
                    {wd}
                  </div>
                ))}
              </div>

              <div className="mt-1 grid grid-cols-7 gap-1">
                {availLoading && !availability
                  ? Array.from({ length: 21 }).map((_, idx) => (
                      <div key={idx} className="h-9 animate-pulse rounded-lg bg-muted" />
                    ))
                  : monthCells.map((cell, idx) => {
                      if (!cell.date) return <div key={`empty-${idx}`} className="h-9" />;
                      const summary = cell.summary;
                      const isAvailable = Boolean(summary?.isDateAvailable);
                      const isSelected = cell.date === selectedDate;
                      const titleText = summary
                        ? isAvailable
                          ? `${summary.availableCount} slot(s) open`
                          : summary.reason ?? 'Unavailable'
                        : 'Outside booking window';
                      return (
                        <button
                          key={cell.date}
                          type="button"
                          disabled={!isAvailable || status === 'submitting'}
                          aria-pressed={isSelected}
                          aria-label={`${formatReadableDate(cell.date)} — ${titleText}`}
                          title={titleText}
                          onClick={() => void handleSelectDate(cell.date as string)}
                          className={`flex h-9 w-full flex-col items-center justify-center rounded-lg text-xs font-semibold transition focus-visible:outline-2 focus-visible:outline-[#006B5C] ${
                            isSelected
                              ? 'bg-[#006B5C] text-white shadow-xs'
                              : isAvailable
                                ? 'border border-[#006B5C]/25 bg-[#E6F4EE]/60 text-[#00382E] hover:border-[#006B5C] hover:bg-[#E6F4EE]'
                                : 'cursor-not-allowed bg-muted/50 text-muted-foreground/60 line-through'
                          }`}
                        >
                          <span>{cell.dayNum}</span>
                        </button>
                      );
                    })}
              </div>

              <div className="mt-3 flex flex-wrap items-center gap-3 text-[11px] text-muted-foreground">
                <span className="inline-flex items-center gap-1">
                  <span className="h-2.5 w-2.5 rounded-sm bg-[#E6F4EE] ring-1 ring-[#006B5C]/40" /> Available
                </span>
                <span className="inline-flex items-center gap-1">
                  <span className="h-2.5 w-2.5 rounded-sm bg-[#006B5C]" /> Selected
                </span>
                <span className="inline-flex items-center gap-1">
                  <span className="h-2.5 w-2.5 rounded-sm bg-muted" /> Unavailable / Booked
                </span>
              </div>
            </div>

            {/* Live time slots for selected date */}
            <div className="flex flex-col rounded-xl border border-border bg-background p-4 lg:col-span-6">
              <div className="mb-3 flex items-center justify-between gap-2">
                <span className="flex items-center gap-1.5 text-sm font-bold text-[#101828]">
                  <Clock className="h-4 w-4 text-[#006B5C]" aria-hidden="true" />
                  {selectedDate ? formatReadableDate(selectedDate) : 'Select a date'}
                </span>
                {availability && (
                  <span className="rounded-full bg-[#E6F4EE] px-2 py-0.5 text-[11px] font-semibold text-[#00473D]">
                    {availability.day.availableCount} open
                  </span>
                )}
              </div>

              {availLoading ? (
                <div className="flex flex-1 items-center justify-center py-8 text-xs text-muted-foreground">
                  <Loader2 className="mr-2 h-4 w-4 animate-spin text-[#006B5C]" aria-hidden="true" />
                  Checking live slot availability...
                </div>
              ) : !availability || availability.day.slots.length === 0 ? (
                <div className="flex flex-1 flex-col items-center justify-center rounded-lg border border-dashed border-border p-6 text-center text-xs text-muted-foreground">
                  <p className="font-semibold text-foreground">
                    {availability?.day.reason ?? 'No slots configured for this date.'}
                  </p>
                  <p className="mt-1">Please choose another highlighted date on the calendar.</p>
                </div>
              ) : (
                <div className="grid max-h-[260px] grid-cols-2 gap-2 overflow-y-auto pr-1 sm:grid-cols-2">
                  {availability.day.slots.map((slot) => {
                    const isOpen = slot.status === 'available';
                    const isPicked = selectedSlot === slot.start;
                    const badge =
                      slot.status === 'booked'
                        ? 'Booked'
                        : slot.status === 'blocked'
                          ? 'Blocked'
                          : slot.status === 'past'
                            ? 'Passed'
                            : slot.maxCapacity > 1
                              ? `${slot.remainingCapacity} left`
                              : 'Open';
                    return (
                      <button
                        key={slot.start}
                        type="button"
                        disabled={!isOpen || status === 'submitting' || !availability.enabled}
                        aria-pressed={isPicked}
                        data-slot-start={slot.start}
                        data-slot-status={slot.status}
                        onClick={() => {
                          setSelectedSlot(slot.start);
                          setErrorText('');
                        }}
                        className={`flex flex-col items-start rounded-lg border px-3 py-2 text-left text-xs transition focus-visible:outline-2 focus-visible:outline-[#006B5C] ${
                          isPicked
                            ? 'border-[#006B5C] bg-[#006B5C] text-white shadow-xs'
                            : isOpen
                              ? 'border-border bg-card text-[#101828] hover:border-[#006B5C] hover:bg-[#E6F4EE]/50'
                              : 'cursor-not-allowed border-border/60 bg-muted/60 text-muted-foreground line-through'
                        }`}
                      >
                        <span className="font-bold">{slot.label}</span>
                        <span
                          className={`mt-0.5 text-[10px] font-semibold uppercase tracking-wide ${
                            isPicked
                              ? 'text-[#B2F5EA]'
                              : isOpen
                                ? 'text-[#006B5C]'
                                : 'text-muted-foreground'
                          }`}
                        >
                          {badge}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}

              {selectedSlot && selectedDate && (
                <p className="mt-3 rounded-lg bg-[#E6F4EE] px-3 py-2 text-xs font-semibold text-[#00382E]">
                  Selected: {formatReadableDate(selectedDate)} ·{' '}
                  {availability?.day.slots.find((s) => s.start === selectedSlot)?.label ?? selectedSlot} (
                  {availability?.config.timezone ?? 'Asia/Kolkata'})
                </p>
              )}
            </div>
          </div>
        </section>

        {/* Step 2: Visitor Details */}
        <section aria-label="Your contact details" className="space-y-4 border-t border-border pt-5">
          <h2 className="text-base font-bold text-[#101828]">2. Your details</h2>
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="demo-name" className="block text-sm font-semibold text-[#101828]">
                Full name *
              </label>
              <input
                id="demo-name"
                name="name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                required
                minLength={2}
                maxLength={120}
                disabled={status === 'submitting'}
                placeholder="Your full name"
                className="mt-1 w-full rounded-lg border border-input bg-card px-3 py-2 text-sm text-[#101828] focus-visible:outline-2 focus-visible:outline-[#008673] disabled:opacity-60"
              />
            </div>
            <div>
              <label htmlFor="demo-email" className="block text-sm font-semibold text-[#101828]">
                Work email *
              </label>
              <input
                id="demo-email"
                name="email"
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
                maxLength={180}
                disabled={status === 'submitting'}
                placeholder="you@company.com"
                className="mt-1 w-full rounded-lg border border-input bg-card px-3 py-2 text-sm text-[#101828] focus-visible:outline-2 focus-visible:outline-[#008673] disabled:opacity-60"
              />
            </div>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="demo-phone" className="block text-sm font-semibold text-[#101828]">
                WhatsApp / Phone *
              </label>
              <input
                id="demo-phone"
                name="phone"
                type="tel"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                required
                maxLength={24}
                disabled={status === 'submitting'}
                placeholder="+91 98000 00000"
                className="mt-1 w-full rounded-lg border border-input bg-card px-3 py-2 text-sm text-[#101828] focus-visible:outline-2 focus-visible:outline-[#008673] disabled:opacity-60"
              />
            </div>
            <div>
              <label htmlFor="demo-company" className="block text-sm font-semibold text-[#101828]">
                Company *
              </label>
              <input
                id="demo-company"
                name="company"
                value={company}
                onChange={(e) => setCompany(e.target.value)}
                required
                minLength={2}
                maxLength={160}
                disabled={status === 'submitting'}
                placeholder="Business or company name"
                className="mt-1 w-full rounded-lg border border-input bg-card px-3 py-2 text-sm text-[#101828] focus-visible:outline-2 focus-visible:outline-[#008673] disabled:opacity-60"
              />
            </div>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="demo-tz" className="block text-sm font-semibold text-[#101828]">
                Your timezone
              </label>
              <select
                id="demo-tz"
                name="timezone"
                value={timezone}
                onChange={(e) => setTimezone(e.target.value)}
                disabled={status === 'submitting'}
                className="mt-1 w-full rounded-lg border border-input bg-card px-3 py-2 text-sm text-[#101828] focus-visible:outline-2 focus-visible:outline-[#008673] disabled:opacity-60"
              >
                <option value="Asia/Kolkata">Asia/Kolkata (IST)</option>
                <option value="Asia/Dubai">Asia/Dubai (GST)</option>
                <option value="Europe/London">Europe/London (GMT/BST)</option>
                <option value="America/New_York">America/New_York (ET)</option>
              </select>
            </div>
            <div>
              <label htmlFor="demo-team" className="block text-sm font-semibold text-[#101828]">
                Team size
              </label>
              <select
                id="demo-team"
                name="teamSize"
                value={teamSize}
                onChange={(e) => setTeamSize(e.target.value)}
                disabled={status === 'submitting'}
                className="mt-1 w-full rounded-lg border border-input bg-card px-3 py-2 text-sm text-[#101828] focus-visible:outline-2 focus-visible:outline-[#008673] disabled:opacity-60"
              >
                <option value="1-5">1–5 people</option>
                <option value="6-20">6–20 people</option>
                <option value="21-100">21–100 people</option>
                <option value="100+">100+ people</option>
              </select>
            </div>
          </div>
          <div>
            <label htmlFor="demo-focus" className="block text-sm font-semibold text-[#101828]">
              What would you like to see? (optional)
            </label>
            <textarea
              id="demo-focus"
              name="focus"
              value={focus}
              onChange={(e) => setFocus(e.target.value)}
              rows={3}
              maxLength={500}
              disabled={status === 'submitting'}
              placeholder="e.g. WhatsApp automation, seat bookings, payment links, multi-tenant agency features..."
              className="mt-1 w-full rounded-lg border border-input bg-card px-3 py-2 text-sm text-[#101828] focus-visible:outline-2 focus-visible:outline-[#008673] disabled:opacity-60"
            />
          </div>
          <label className="flex items-start gap-2.5 text-xs text-[#475467]">
            <input
              type="checkbox"
              name="consent"
              checked={consent}
              onChange={(e) => setConsent(e.target.checked)}
              required
              disabled={status === 'submitting'}
              className="mt-0.5 h-4 w-4 accent-[#008673]"
            />
            <span>
              I consent to BizVoxa contacting me about this demo booking under the{' '}
              <Link href="/privacy" className="font-semibold text-[#008673] underline">
                Privacy Policy
              </Link>
              .
            </span>
          </label>
        </section>

        {errorText && (
          <div
            role="alert"
            className="flex items-start gap-2 rounded-lg border border-[#BA1A1A]/30 bg-[#FFEDEA] p-3 text-xs font-medium text-[#410002]"
          >
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{errorText}</span>
          </div>
        )}

        <button
          type="submit"
          disabled={status === 'submitting' || (availability !== null && !availability.enabled)}
          aria-busy={status === 'submitting'}
          className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-[#006B5C] px-5 py-2.5 text-sm font-semibold text-white hover:bg-[#00584B] disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#006B5C] sm:w-auto"
        >
          {status === 'submitting' && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
          {status === 'submitting' ? 'Confirming demo slot...' : 'Confirm Demo Booking'}
        </button>
      </form>

      <AdminModal
        open={Boolean(confirmation)}
        onClose={() => setConfirmation(null)}
        title="Demo Booking Confirmed"
        subtitle="Your slot has been reserved and locked exclusively for you."
        icon={<CheckCircle2 className="h-5 w-5 text-[#006B5C]" aria-hidden="true" />}
        size="md"
        footer={
          <>
            <button
              type="button"
              onClick={() => setConfirmation(null)}
              className="rounded-lg border border-border bg-card px-4 py-2 text-sm font-semibold text-foreground hover:bg-muted"
            >
              Close
            </button>
            <Link
              href="/"
              className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-[#006B5C] px-4 py-2 text-sm font-semibold text-white hover:bg-[#00584B]"
            >
              <Home className="h-4 w-4" aria-hidden="true" />
              Go to Homepage
            </Link>
          </>
        }
      >
        {confirmation && (
          <div className="space-y-4">
            <div className="rounded-xl border border-[#006B5C]/25 bg-[#E6F4EE] p-4 text-sm text-[#00382E]">
              <p className="font-semibold">We look forward to speaking with {confirmation.company}!</p>
              <p className="mt-1 text-xs opacity-90">
                A confirmation email has been sent to <span className="font-semibold">{confirmation.email}</span>.
              </p>
            </div>
            <dl className="divide-y divide-border rounded-xl border border-border bg-muted/30 text-xs sm:text-sm">
              <div className="flex items-center justify-between gap-3 px-4 py-2.5">
                <dt className="text-muted-foreground">Booking Reference</dt>
                <dd className="font-mono font-bold text-[#006B5C]">{confirmation.referenceCode}</dd>
              </div>
              <div className="flex items-center justify-between gap-3 px-4 py-2.5">
                <dt className="text-muted-foreground">Date</dt>
                <dd className="font-semibold text-foreground">{formatReadableDate(confirmation.bookingDate)}</dd>
              </div>
              <div className="flex items-center justify-between gap-3 px-4 py-2.5">
                <dt className="text-muted-foreground">Time Slot</dt>
                <dd className="font-semibold text-foreground">
                  {confirmation.slotLabel} ({confirmation.timezone})
                </dd>
              </div>
              <div className="flex items-center justify-between gap-3 px-4 py-2.5">
                <dt className="text-muted-foreground">Duration</dt>
                <dd className="font-medium text-foreground">{confirmation.durationMinutes} minutes</dd>
              </div>
              <div className="flex items-center justify-between gap-3 px-4 py-2.5">
                <dt className="text-muted-foreground">Status</dt>
                <dd>
                  <span className="rounded-full bg-[#E6F4EE] px-2.5 py-0.5 text-xs font-bold text-[#00473D]">
                    {confirmation.status}
                  </span>
                </dd>
              </div>
            </dl>
          </div>
        )}
      </AdminModal>
    </>
  );
}
