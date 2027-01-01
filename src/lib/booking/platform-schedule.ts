/**
 * Shared Platform Scheduling & Availability Engine for Demo Bookings, Meetings,
 * and Appointments (`public.public_inquiries` + `public.platform_settings`).
 *
 * Single source of truth consumed identically by:
 *   - `GET /api/public/book-demo/availability`
 *   - `POST /api/public/book-demo`
 *   - `GET/POST/PATCH /api/admin/inquiries`
 *   - `GET/PUT /api/admin/inquiries/schedule`
 *   - `/book-demo` and `/admin?tab=support`
 */

import { z } from 'zod';

export const INQUIRY_KINDS = ['contact', 'book_demo', 'meeting', 'appointment'] as const;
export type InquiryKind = (typeof INQUIRY_KINDS)[number];

export const BOOKING_KINDS = ['book_demo', 'meeting', 'appointment'] as const;
export type BookingKind = (typeof BOOKING_KINDS)[number];

export const ALL_INQUIRY_STATUSES = [
  'new',
  'pending',
  'in_progress',
  'contacted',
  'scheduled',
  'confirmed',
  'resolved',
  'completed',
  'cancelled',
  'closed',
  'spam',
] as const;
export type InquiryStatus = (typeof ALL_INQUIRY_STATUSES)[number];

export const CONTACT_STATUSES = ['new', 'pending', 'in_progress', 'resolved', 'closed', 'spam'] as const;
export const BOOKING_STATUSES = ['new', 'pending', 'scheduled', 'confirmed', 'completed', 'cancelled', 'closed', 'spam'] as const;

export const PLATFORM_SCHEDULE_SETTINGS_KEY = 'platform_booking_schedule';

const TIME_HHMM_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const DATE_ISO_RE = /^\d{4}-\d{2}-\d{2}$/;

export const TimeWindowSchema = z
  .object({
    start: z.string().regex(TIME_HHMM_RE, 'Use HH:mm 24-hour format (e.g. 10:00)'),
    end: z.string().regex(TIME_HHMM_RE, 'Use HH:mm 24-hour format (e.g. 18:00)'),
  })
  .refine((w) => toMinutes(w.end) > toMinutes(w.start), {
    message: 'End time must be after start time',
  });

export const WorkingDaySchema = z.object({
  enabled: z.boolean().default(false),
  windows: z.array(TimeWindowSchema).default([]),
});

export const HolidayRuleSchema = z
  .object({
    id: z.string().trim().min(1).max(80),
    startDate: z.string().regex(DATE_ISO_RE, 'Use YYYY-MM-DD'),
    endDate: z.string().regex(DATE_ISO_RE, 'Use YYYY-MM-DD'),
    label: z.string().trim().min(1).max(120).default('Holiday'),
  })
  .refine((h) => h.endDate >= h.startDate, {
    message: 'Holiday end date must be on or after start date',
  });

export const BlockedSlotRuleSchema = z
  .object({
    id: z.string().trim().min(1).max(80),
    date: z.string().regex(DATE_ISO_RE, 'Use YYYY-MM-DD'),
    start: z.string().regex(TIME_HHMM_RE),
    end: z.string().regex(TIME_HHMM_RE),
    label: z.string().trim().min(1).max(120).default('Blocked'),
  })
  .refine((b) => toMinutes(b.end) > toMinutes(b.start), {
    message: 'Blocked end time must be after start time',
  });

export const SpecialScheduleRuleSchema = z.object({
  id: z.string().trim().min(1).max(80),
  date: z.string().regex(DATE_ISO_RE, 'Use YYYY-MM-DD'),
  enabled: z.boolean().default(true),
  windows: z.array(TimeWindowSchema).default([]),
  note: z.string().trim().max(120).default(''),
});

export const PlatformScheduleConfigSchema = z.object({
  timezone: z.string().trim().min(3).max(64).default('Asia/Kolkata'),
  slotDurationMinutes: z.number().int().min(10).max(240).default(30),
  bufferMinutes: z.number().int().min(0).max(120).default(15),
  capacityPerSlot: z.number().int().min(1).max(50).default(1),
  minNoticeMinutes: z.number().int().min(0).max(10080).default(60),
  maxAdvanceDays: z.number().int().min(1).max(180).default(45),
  workingDays: z.record(z.string().regex(/^[0-6]$/), WorkingDaySchema),
  holidays: z.array(HolidayRuleSchema).default([]),
  blockedSlots: z.array(BlockedSlotRuleSchema).default([]),
  specialSchedules: z.array(SpecialScheduleRuleSchema).default([]),
  enabledKinds: z
    .object({
      book_demo: z.boolean().default(true),
      meeting: z.boolean().default(true),
      appointment: z.boolean().default(true),
    })
    .default({ book_demo: true, meeting: true, appointment: true }),
  defaultNotificationEmail: z.string().trim().email().default('Support@BizVoxa.Top'),
});

export type PlatformScheduleConfig = z.infer<typeof PlatformScheduleConfigSchema>;

export const DEFAULT_PLATFORM_SCHEDULE_CONFIG: PlatformScheduleConfig = {
  timezone: 'Asia/Kolkata',
  slotDurationMinutes: 30,
  bufferMinutes: 15,
  capacityPerSlot: 1,
  minNoticeMinutes: 60,
  maxAdvanceDays: 45,
  workingDays: {
    '0': { enabled: false, windows: [] },
    '1': { enabled: true, windows: [{ start: '10:00', end: '13:00' }, { start: '14:00', end: '18:00' }] },
    '2': { enabled: true, windows: [{ start: '10:00', end: '13:00' }, { start: '14:00', end: '18:00' }] },
    '3': { enabled: true, windows: [{ start: '10:00', end: '13:00' }, { start: '14:00', end: '18:00' }] },
    '4': { enabled: true, windows: [{ start: '10:00', end: '13:00' }, { start: '14:00', end: '18:00' }] },
    '5': { enabled: true, windows: [{ start: '10:00', end: '13:00' }, { start: '14:00', end: '18:00' }] },
    '6': { enabled: true, windows: [{ start: '10:00', end: '14:00' }] },
  },
  holidays: [],
  blockedSlots: [],
  specialSchedules: [],
  enabledKinds: { book_demo: true, meeting: true, appointment: true },
  defaultNotificationEmail: 'Support@BizVoxa.Top',
};

export interface ExistingPlatformBooking {
  id: string;
  booking_date: string | null;
  slot_start: string | null;
  slot_end: string | null;
  capacity_units?: number | null;
  status: string;
}

export interface ComputedPlatformSlot {
  start: string;
  end: string;
  label: string;
  status: 'available' | 'booked' | 'past' | 'blocked';
  bookedCount: number;
  remainingCapacity: number;
  maxCapacity: number;
  reason?: string;
}

export interface ComputedDayAvailability {
  date: string;
  weekday: number;
  weekdayShort: string;
  isDateAvailable: boolean;
  reason: string | null;
  slots: ComputedPlatformSlot[];
  availableCount: number;
  totalCount: number;
}

export function toMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number);
  return (h || 0) * 60 + (m || 0);
}

export function fromMinutes(total: number): string {
  const clamped = Math.max(0, Math.min(23 * 60 + 59, Math.round(total)));
  const h = Math.floor(clamped / 60);
  const m = clamped % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

export function formatTime12h(hhmm: string): string {
  const [hRaw, mRaw] = hhmm.split(':').map(Number);
  const h = hRaw || 0;
  const m = mRaw || 0;
  const period = h >= 12 ? 'PM' : 'AM';
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${String(h12).padStart(2, '0')}:${String(m).padStart(2, '0')} ${period}`;
}

export function rangesOverlap(aStart: number, aEnd: number, bStart: number, bEnd: number): boolean {
  return aStart < bEnd && aEnd > bStart;
}

export function getNowInTimezone(timezone: string, nowDate: Date = new Date()): { dateIso: string; minutesOfDay: number } {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: safeTimeZone(timezone),
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(nowDate);
  const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  const hour = Number(map.hour === '24' ? '0' : map.hour);
  const minute = Number(map.minute ?? '0');
  return {
    dateIso: `${map.year}-${map.month}-${map.day}`,
    minutesOfDay: hour * 60 + minute,
  };
}

export function safeTimeZone(tz: string | undefined): string {
  if (!tz) return 'Asia/Kolkata';
  try {
    Intl.DateTimeFormat('en-US', { timeZone: tz });
    return tz;
  } catch {
    return 'Asia/Kolkata';
  }
}

export function addDaysIso(dateIso: string, days: number): string {
  const d = new Date(`${dateIso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

const WEEKDAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;

export function getIsoWeekday(dateIso: string): number {
  return new Date(`${dateIso}T00:00:00Z`).getUTCDay();
}

export function isActiveBlockingStatus(status: string): boolean {
  return status !== 'cancelled' && status !== 'closed' && status !== 'spam';
}

export function generateReferenceCode(kind: InquiryKind, randomHex?: string): string {
  const year = new Date().getUTCFullYear();
  const suffix = (randomHex ?? Math.random().toString(16).slice(2, 10)).toUpperCase().slice(0, 6);
  const prefix =
    kind === 'book_demo'
      ? 'BVX-DEMO'
      : kind === 'meeting'
        ? 'BVX-MTG'
        : kind === 'appointment'
          ? 'BVX-APT'
          : 'BVX-INQ';
  return `${prefix}-${year}-${suffix}`;
}

export function computeDayAvailability(params: {
  config: PlatformScheduleConfig;
  targetDate: string;
  activeBookings: readonly ExistingPlatformBooking[];
  now?: Date;
  excludeInquiryId?: string;
}): ComputedDayAvailability {
  const { config, targetDate, activeBookings, excludeInquiryId } = params;
  const tz = safeTimeZone(config.timezone);
  const nowInfo = getNowInTimezone(tz, params.now ?? new Date());
  const weekday = getIsoWeekday(targetDate);
  const weekdayShort = WEEKDAY_SHORT[weekday];

  if (!DATE_ISO_RE.test(targetDate)) {
    return { date: targetDate, weekday, weekdayShort, isDateAvailable: false, reason: 'Invalid date', slots: [], availableCount: 0, totalCount: 0 };
  }
  if (targetDate < nowInfo.dateIso) {
    return { date: targetDate, weekday, weekdayShort, isDateAvailable: false, reason: 'Past date', slots: [], availableCount: 0, totalCount: 0 };
  }
  const maxDate = addDaysIso(nowInfo.dateIso, config.maxAdvanceDays);
  if (targetDate > maxDate) {
    return { date: targetDate, weekday, weekdayShort, isDateAvailable: false, reason: `Beyond ${config.maxAdvanceDays}-day window`, slots: [], availableCount: 0, totalCount: 0 };
  }

  const holiday = config.holidays.find((h) => targetDate >= h.startDate && targetDate <= h.endDate);
  if (holiday) {
    return { date: targetDate, weekday, weekdayShort, isDateAvailable: false, reason: holiday.label || 'Holiday', slots: [], availableCount: 0, totalCount: 0 };
  }

  const special = config.specialSchedules.find((s) => s.date === targetDate);
  const dayRule = special
    ? { enabled: special.enabled, windows: special.windows }
    : (config.workingDays[String(weekday)] ?? { enabled: false, windows: [] });

  if (!dayRule.enabled || dayRule.windows.length === 0) {
    return {
      date: targetDate,
      weekday,
      weekdayShort,
      isDateAvailable: false,
      reason: special?.note || 'Non-working day',
      slots: [],
      availableCount: 0,
      totalCount: 0,
    };
  }

  const duration = config.slotDurationMinutes;
  const step = Math.max(10, duration + config.bufferMinutes);
  const maxCap = config.capacityPerSlot;
  const dayBookings = activeBookings.filter(
    (b) =>
      b.id !== excludeInquiryId &&
      b.booking_date === targetDate &&
      b.slot_start &&
      b.slot_end &&
      isActiveBlockingStatus(b.status)
  );
  const dayBlocked = config.blockedSlots.filter((b) => b.date === targetDate);

  const slots: ComputedPlatformSlot[] = [];
  const seenStarts = new Set<string>();

  for (const win of [...dayRule.windows].sort((a, b) => toMinutes(a.start) - toMinutes(b.start))) {
    const winStart = toMinutes(win.start);
    const winEnd = toMinutes(win.end);
    for (let cursor = winStart; cursor + duration <= winEnd; cursor += step) {
      const start = fromMinutes(cursor);
      if (seenStarts.has(start)) continue;
      seenStarts.add(start);
      const end = fromMinutes(cursor + duration);
      const endMin = cursor + duration;

      // Check expired / minNotice cutoff when targetDate is today in schedule timezone
      const isPastCutoff =
        targetDate === nowInfo.dateIso && cursor < nowInfo.minutesOfDay + config.minNoticeMinutes;
      const blockedHit = dayBlocked.find((b) =>
        rangesOverlap(cursor, endMin, toMinutes(b.start), toMinutes(b.end))
      );

      let bookedCount = 0;
      for (const bk of dayBookings) {
        const bStart = toMinutes(bk.slot_start as string);
        const bEnd = toMinutes(bk.slot_end as string);
        if (rangesOverlap(cursor, endMin, bStart, bEnd)) {
          bookedCount += Math.max(1, Number(bk.capacity_units ?? 1));
        }
      }
      const remainingCapacity = Math.max(0, maxCap - bookedCount);

      let status: ComputedPlatformSlot['status'] = 'available';
      let reason: string | undefined;
      if (blockedHit) {
        status = 'blocked';
        reason = blockedHit.label || 'Blocked by admin';
      } else if (isPastCutoff) {
        status = 'past';
        reason = 'Expired / minimum notice passed';
      } else if (remainingCapacity <= 0) {
        status = 'booked';
        reason = 'Fully booked';
      }

      slots.push({
        start,
        end,
        label: `${formatTime12h(start)} – ${formatTime12h(end)}`,
        status,
        bookedCount,
        remainingCapacity,
        maxCapacity: maxCap,
        reason,
      });
    }
  }

  slots.sort((a, b) => toMinutes(a.start) - toMinutes(b.start));
  const availableCount = slots.filter((s) => s.status === 'available').length;
  return {
    date: targetDate,
    weekday,
    weekdayShort,
    isDateAvailable: availableCount > 0,
    reason: availableCount === 0 ? 'All slots unavailable' : null,
    slots,
    availableCount,
    totalCount: slots.length,
  };
}

export function computeDateCalendarSummary(params: {
  config: PlatformScheduleConfig;
  activeBookings: readonly ExistingPlatformBooking[];
  days?: number;
  now?: Date;
}): ComputedDayAvailability[] {
  const tz = safeTimeZone(params.config.timezone);
  const now = params.now ?? new Date();
  const { dateIso: todayIso } = getNowInTimezone(tz, now);
  const horizon = Math.min(Math.max(1, params.days ?? params.config.maxAdvanceDays), 90);
  const out: ComputedDayAvailability[] = [];
  for (let i = 0; i < horizon; i++) {
    const d = addDaysIso(todayIso, i);
    out.push(
      computeDayAvailability({
        config: params.config,
        targetDate: d,
        activeBookings: params.activeBookings,
        now,
      })
    );
  }
  return out;
}
