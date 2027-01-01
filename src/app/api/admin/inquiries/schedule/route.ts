import { NextResponse, type NextRequest } from 'next/server';
import { requirePlatformRole } from '@/lib/auth/platform';
import { toErrorResponse } from '@/lib/auth/account';
import { createServiceClient } from '@/lib/supabase/service';
import {
  PLATFORM_SCHEDULE_SETTINGS_KEY,
  PlatformScheduleConfigSchema,
  getIsoWeekday,
  getNowInTimezone,
  rangesOverlap,
  safeTimeZone,
  toMinutes,
} from '@/lib/booking/platform-schedule';
import { loadPlatformScheduleConfig } from '@/lib/booking/platform-schedule-server';

export async function GET() {
  try {
    await requirePlatformRole('super_admin');
    const config = await loadPlatformScheduleConfig();
    const tz = safeTimeZone(config.timezone);
    const { dateIso: todayIso } = getNowInTimezone(tz);

    const admin = createServiceClient();
    const { data: upcoming } = await admin
      .from('public_inquiries')
      .select('id, kind, name, booking_date, slot_start, slot_end, status, reference_code')
      .in('kind', ['book_demo', 'meeting', 'appointment'])
      .gte('booking_date', todayIso)
      .not('status', 'in', '(cancelled,closed,spam)')
      .order('booking_date', { ascending: true })
      .order('slot_start', { ascending: true })
      .limit(200);

    return NextResponse.json({
      data: config,
      upcomingCount: (upcoming ?? []).length,
      upcoming: upcoming ?? [],
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function PUT(request: NextRequest) {
  try {
    const operator = await requirePlatformRole('super_admin');
    const raw = await request.json().catch(() => null);
    const parsed = PlatformScheduleConfigSchema.safeParse(raw);
    if (!parsed.success) {
      const first = parsed.error.issues[0];
      return NextResponse.json(
        {
          error: first ? `${first.path.join('.') || 'Schedule'}: ${first.message}` : 'Invalid schedule configuration.',
          issues: parsed.error.flatten(),
        },
        { status: 400 }
      );
    }

    const nextCfg = {
      ...parsed.data,
      timezone: safeTimeZone(parsed.data.timezone),
    };

    const admin = createServiceClient();
    const { dateIso: todayIso } = getNowInTimezone(nextCfg.timezone);

    // Check existing future bookings for schedule conflicts so admins get explicit warnings
    const { data: futureBookings } = await admin
      .from('public_inquiries')
      .select('id, name, kind, booking_date, slot_start, slot_end, status, reference_code')
      .in('kind', ['book_demo', 'meeting', 'appointment'])
      .gte('booking_date', todayIso)
      .not('status', 'in', '(cancelled,closed,spam)')
      .limit(300);

    const warnings: string[] = [];
    for (const bk of futureBookings ?? []) {
      const dateIso = String(bk.booking_date ?? '');
      if (!dateIso) continue;
      const holiday = nextCfg.holidays.find((h) => dateIso >= h.startDate && dateIso <= h.endDate);
      if (holiday) {
        warnings.push(`${bk.reference_code ?? bk.name} on ${dateIso} overlaps holiday "${holiday.label}".`);
        continue;
      }
      const special = nextCfg.specialSchedules.find((s) => s.date === dateIso);
      const dayRule = special
        ? { enabled: special.enabled, windows: special.windows }
        : nextCfg.workingDays[String(getIsoWeekday(dateIso))];
      if (!dayRule?.enabled || dayRule.windows.length === 0) {
        warnings.push(`${bk.reference_code ?? bk.name} on ${dateIso} falls on a non-working day.`);
        continue;
      }
      if (bk.slot_start && bk.slot_end) {
        const sStart = toMinutes(String(bk.slot_start));
        const sEnd = toMinutes(String(bk.slot_end));
        const blockedHit = nextCfg.blockedSlots.find(
          (b) => b.date === dateIso && rangesOverlap(sStart, sEnd, toMinutes(b.start), toMinutes(b.end))
        );
        if (blockedHit) {
          warnings.push(`${bk.reference_code ?? bk.name} (${bk.slot_start}–${bk.slot_end}) overlaps blocked slot "${blockedHit.label}".`);
        }
      }
    }

    const { error } = await admin.from('platform_settings').upsert(
      {
        key: PLATFORM_SCHEDULE_SETTINGS_KEY,
        category: 'general',
        label: 'Platform Demo, Meeting & Appointment Schedule',
        description:
          'Admin-managed working days, time windows, duration, buffer, capacity, holidays, and blocked slots for /book-demo and Admin bookings.',
        value_json: nextCfg,
        is_public: true,
        updated_at: new Date().toISOString(),
        updated_by: operator.userId,
      },
      { onConflict: 'key' }
    );

    if (error) {
      return NextResponse.json({ error: 'Could not save booking schedule.' }, { status: 500 });
    }

    await admin.from('audit_logs').insert({
      tenant_id: null,
      actor_user_id: operator.userId,
      actor_platform_role: 'super_admin',
      action: 'booking_schedule.updated',
      target_type: 'platform_settings',
      target_id: PLATFORM_SCHEDULE_SETTINGS_KEY,
      metadata: {
        timezone: nextCfg.timezone,
        slotDurationMinutes: nextCfg.slotDurationMinutes,
        bufferMinutes: nextCfg.bufferMinutes,
        capacityPerSlot: nextCfg.capacityPerSlot,
        holidays: nextCfg.holidays.length,
        blockedSlots: nextCfg.blockedSlots.length,
        specialSchedules: nextCfg.specialSchedules.length,
        warningsCount: warnings.length,
      },
    });

    return NextResponse.json({ ok: true, data: nextCfg, warnings });
  } catch (err) {
    return toErrorResponse(err);
  }
}
