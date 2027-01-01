import { NextResponse, type NextRequest } from 'next/server';
import { checkRateLimit, getClientIp } from '@/lib/rate-limit';
import { createServiceClient } from '@/lib/supabase/service';
import {
  addDaysIso,
  computeDateCalendarSummary,
  computeDayAvailability,
  getNowInTimezone,
  safeTimeZone,
  type ExistingPlatformBooking,
} from '@/lib/booking/platform-schedule';
import { loadPlatformScheduleConfig } from '@/lib/booking/platform-schedule-server';

const DATE_ISO_RE = /^\d{4}-\d{2}-\d{2}$/;

export async function GET(request: NextRequest) {
  const ip = getClientIp(request);
  const rl = checkRateLimit(`public-demo-avail:${ip}`, { limit: 60, windowMs: 60_000 });
  if (!rl.success) {
    return NextResponse.json(
      { error: 'Too many availability checks. Please wait a moment.' },
      { status: 429, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  const kindParam = (request.nextUrl.searchParams.get('kind') ?? 'book_demo').trim();
  const kind = kindParam === 'meeting' || kindParam === 'appointment' ? kindParam : 'book_demo';
  const requestedDateParam = (request.nextUrl.searchParams.get('date') ?? '').trim();

  const config = await loadPlatformScheduleConfig();
  const tz = safeTimeZone(config.timezone);
  const now = new Date();
  const { dateIso: todayIso } = getNowInTimezone(tz, now);
  const maxDateIso = addDaysIso(todayIso, config.maxAdvanceDays);

  let activeBookings: ExistingPlatformBooking[] = [];
  if (process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY) {
    const admin = createServiceClient();
    const { data, error } = await admin
      .from('public_inquiries')
      .select('id, booking_date, slot_start, slot_end, capacity_units, status')
      .in('kind', ['book_demo', 'meeting', 'appointment'])
      .gte('booking_date', todayIso)
      .lte('booking_date', maxDateIso)
      .not('status', 'in', '(cancelled,closed,spam)');

    if (error) {
      return NextResponse.json(
        { error: 'Could not load booking availability right now.' },
        { status: 500, headers: { 'Cache-Control': 'no-store' } }
      );
    }
    activeBookings = (data ?? []) as ExistingPlatformBooking[];
  }

  const calendar = computeDateCalendarSummary({
    config,
    activeBookings,
    days: config.maxAdvanceDays,
    now,
  });

  const firstOpen = calendar.find((d) => d.isDateAvailable)?.date ?? todayIso;
  const selectedDate = DATE_ISO_RE.test(requestedDateParam) ? requestedDateParam : firstOpen;

  const day = computeDayAvailability({
    config,
    targetDate: selectedDate,
    activeBookings,
    now,
  });

  // Never leak PII or admin notification emails on this public endpoint
  return NextResponse.json(
    {
      ok: true,
      kind,
      enabled: config.enabledKinds[kind],
      todayIso,
      maxDateIso,
      selectedDate,
      config: {
        timezone: tz,
        slotDurationMinutes: config.slotDurationMinutes,
        bufferMinutes: config.bufferMinutes,
        capacityPerSlot: config.capacityPerSlot,
        minNoticeMinutes: config.minNoticeMinutes,
        maxAdvanceDays: config.maxAdvanceDays,
      },
      calendar: calendar.map((c) => ({
        date: c.date,
        weekday: c.weekday,
        weekdayShort: c.weekdayShort,
        isDateAvailable: c.isDateAvailable,
        reason: c.reason,
        availableCount: c.availableCount,
        totalCount: c.totalCount,
      })),
      day,
    },
    { status: 200, headers: { 'Cache-Control': 'no-store' } }
  );
}
