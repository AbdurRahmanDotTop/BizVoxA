import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { requirePermission } from '@/lib/tenancy/context';
import { requireFeature } from '@/lib/billing/feature-access';
import { toErrorResponse } from '@/lib/auth/account';
import { createServiceClient } from '@/lib/supabase/service';
import {
  ACTIVE_OCCUPYING_STATUSES,
  buildIsoRangeForHoliday,
  findConflictingBookingsForRange,
  hhmmToMinutes,
} from '@/lib/booking/availability';

const RuleSchema = z.object({
  kind: z.literal('rule'),
  weekday: z.number().int().min(0).max(6),
  startHhmm: z.string().regex(/^\d{2}:\d{2}$/),
  endHhmm: z.string().regex(/^\d{2}:\d{2}$/),
  slotIntervalMinutes: z.number().int().min(5).max(240).default(30),
  resourceId: z.string().uuid().optional().nullable(),
  staffId: z.string().uuid().optional().nullable(),
});

const WeekdayToggleSchema = z.object({
  kind: z.literal('weekday_toggle'),
  weekday: z.number().int().min(0).max(6),
  working: z.boolean(),
  startHhmm: z.string().regex(/^\d{2}:\d{2}$/).default('10:00'),
  endHhmm: z.string().regex(/^\d{2}:\d{2}$/).default('18:00'),
  slotIntervalMinutes: z.number().int().min(5).max(240).default(30),
});

const HolidaySchema = z.object({
  kind: z.literal('holiday'),
  dateIso: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  endDateIso: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().or(z.literal('')),
  startHhmm: z.string().regex(/^\d{2}:\d{2}$/).optional().or(z.literal('')),
  endHhmm: z.string().regex(/^\d{2}:\d{2}$/).optional().or(z.literal('')),
  reason: z.string().trim().min(2).max(200).default('Holiday / Unavailable'),
  resourceId: z.string().uuid().optional().nullable(),
  staffId: z.string().uuid().optional().nullable(),
});

/**
 * Tenant-scoped working days/hours (Mon–Sun multi-interval + toggle) &
 * Holidays / Blocked Dates (single date, date-range, partial-day time slot)
 * with conflict detection warning against existing active bookings!
 *
 * Uses `createServiceClient()` with explicit `.eq('tenant_id', ctx.tenantId)`
 * (RLS policies also fixed in migration 090 for defense-in-depth).
 */
export async function GET() {
  try {
    const ctx = await requirePermission('bookings:read');
    await requireFeature('whatsapp_booking', ctx.tenantId);
    const admin = createServiceClient();
    const [rulesRes, excRes, settingsRes] = await Promise.all([
      admin
        .from('availability_rules')
        .select('id, weekday, start_hhmm, end_hhmm, slot_interval_minutes, resource_id, staff_id')
        .eq('tenant_id', ctx.tenantId)
        .order('weekday')
        .order('start_hhmm'),
      admin
        .from('availability_exceptions')
        .select('id, blocked_range, reason, resource_id, staff_id')
        .eq('tenant_id', ctx.tenantId),
      admin.from('tenant_settings').select('timezone').eq('tenant_id', ctx.tenantId).maybeSingle(),
    ]);
    if (rulesRes.error || excRes.error) {
      return NextResponse.json({ error: 'Could not load booking schedules' }, { status: 500 });
    }
    return NextResponse.json({
      rules: rulesRes.data ?? [],
      holidays: excRes.data ?? [],
      timeZone: settingsRes.data?.timezone || 'Asia/Kolkata',
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function POST(request: NextRequest) {
  try {
    const ctx = await requirePermission('bookings:configure');
    await requireFeature('whatsapp_booking', ctx.tenantId);
    const raw = await request.json().catch(() => null);
    const admin = createServiceClient();

    if (raw?.kind === 'weekday_toggle') {
      const parsed = WeekdayToggleSchema.safeParse(raw);
      if (!parsed.success) return NextResponse.json({ error: 'Invalid weekday toggle payload' }, { status: 400 });
      if (!parsed.data.working) {
        await admin
          .from('availability_rules')
          .delete()
          .eq('tenant_id', ctx.tenantId)
          .eq('weekday', parsed.data.weekday)
          .is('resource_id', null)
          .is('staff_id', null);
        return NextResponse.json({ ok: true, working: false });
      }
      if (hhmmToMinutes(parsed.data.endHhmm) <= hhmmToMinutes(parsed.data.startHhmm)) {
        return NextResponse.json({ error: 'End time must be after start time.' }, { status: 400 });
      }
      const { data: existing } = await admin
        .from('availability_rules')
        .select('id')
        .eq('tenant_id', ctx.tenantId)
        .eq('weekday', parsed.data.weekday)
        .is('resource_id', null)
        .is('staff_id', null);
      if (existing && existing.length > 0) {
        return NextResponse.json({ ok: true, working: true });
      }
      const { data, error } = await admin
        .from('availability_rules')
        .insert({
          tenant_id: ctx.tenantId,
          weekday: parsed.data.weekday,
          start_hhmm: parsed.data.startHhmm,
          end_hhmm: parsed.data.endHhmm,
          slot_interval_minutes: parsed.data.slotIntervalMinutes,
        })
        .select('*')
        .single();
      if (error || !data) return NextResponse.json({ error: 'Could not enable working day' }, { status: 500 });
      return NextResponse.json({ ok: true, working: true, data }, { status: 201 });
    }

    if (raw?.kind === 'rule') {
      const parsed = RuleSchema.safeParse(raw);
      if (!parsed.success) return NextResponse.json({ error: 'Invalid working hours rule' }, { status: 400 });
      if (hhmmToMinutes(parsed.data.endHhmm) <= hhmmToMinutes(parsed.data.startHhmm)) {
        return NextResponse.json({ error: 'End time must be after start time.' }, { status: 400 });
      }
      if (parsed.data.resourceId) {
        const { data: r } = await admin.from('resources').select('id').eq('id', parsed.data.resourceId).eq('tenant_id', ctx.tenantId).maybeSingle();
        if (!r) return NextResponse.json({ error: 'Invalid resource for this workspace.' }, { status: 400 });
      }
      if (parsed.data.staffId) {
        const { data: s } = await admin.from('staff_members').select('id').eq('id', parsed.data.staffId).eq('tenant_id', ctx.tenantId).maybeSingle();
        if (!s) return NextResponse.json({ error: 'Invalid staff member for this workspace.' }, { status: 400 });
      }
      const { data, error } = await admin
        .from('availability_rules')
        .insert({
          tenant_id: ctx.tenantId,
          weekday: parsed.data.weekday,
          start_hhmm: parsed.data.startHhmm,
          end_hhmm: parsed.data.endHhmm,
          slot_interval_minutes: parsed.data.slotIntervalMinutes,
          resource_id: parsed.data.resourceId ?? null,
          staff_id: parsed.data.staffId ?? null,
        })
        .select('*')
        .single();
      if (error || !data) return NextResponse.json({ error: 'Could not save working hours rule' }, { status: 500 });
      return NextResponse.json({ ok: true, data }, { status: 201 });
    }

    const parsed = HolidaySchema.safeParse(raw);
    if (!parsed.success) {
      return NextResponse.json({ error: 'Invalid holiday / blocked range payload' }, { status: 400 });
    }

    if (parsed.data.resourceId) {
      const { data: r } = await admin.from('resources').select('id').eq('id', parsed.data.resourceId).eq('tenant_id', ctx.tenantId).maybeSingle();
      if (!r) return NextResponse.json({ error: 'Invalid resource for this workspace.' }, { status: 400 });
    }
    if (parsed.data.staffId) {
      const { data: s } = await admin.from('staff_members').select('id').eq('id', parsed.data.staffId).eq('tenant_id', ctx.tenantId).maybeSingle();
      if (!s) return NextResponse.json({ error: 'Invalid staff member for this workspace.' }, { status: 400 });
    }

    const { data: settingsRow } = await admin.from('tenant_settings').select('timezone').eq('tenant_id', ctx.tenantId).maybeSingle();
    const tz = settingsRow?.timezone || 'Asia/Kolkata';

    const range = buildIsoRangeForHoliday({
      startDateIso: parsed.data.dateIso,
      endDateIso: parsed.data.endDateIso || null,
      startHhmm: parsed.data.startHhmm || null,
      endHhmm: parsed.data.endHhmm || null,
      timeZone: tz,
    });
    if (!range) {
      return NextResponse.json({ error: 'Blocked end date/time must be after start date/time.' }, { status: 400 });
    }

    // Warn admins if existing active bookings fall inside the newly blocked window!
    const { data: existingBookings } = await admin
      .from('bookings')
      .select('id, resource_id, staff_id, starts_at, ends_at, status, customer_name')
      .eq('tenant_id', ctx.tenantId)
      .in('status', [...ACTIVE_OCCUPYING_STATUSES])
      .lt('starts_at', range.endIso)
      .gt('ends_at', range.startIso);

    const conflicts = findConflictingBookingsForRange(
      Date.parse(range.startIso),
      Date.parse(range.endIso),
      existingBookings ?? [],
      { resourceId: parsed.data.resourceId, staffId: parsed.data.staffId }
    ).map((b) => ({
      id: b.id,
      customer_name: b.customer_name ?? 'Customer',
      starts_at: b.starts_at,
      status: b.status,
    }));

    const { data, error } = await admin
      .from('availability_exceptions')
      .insert({
        tenant_id: ctx.tenantId,
        blocked_range: range.pgRange,
        reason: parsed.data.reason,
        resource_id: parsed.data.resourceId ?? null,
        staff_id: parsed.data.staffId ?? null,
      })
      .select('*')
      .single();

    if (error || !data) return NextResponse.json({ error: 'Could not save holiday' }, { status: 500 });
    return NextResponse.json({ ok: true, data, conflicts }, { status: 201 });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const ctx = await requirePermission('bookings:configure');
    await requireFeature('whatsapp_booking', ctx.tenantId);
    const kind = request.nextUrl.searchParams.get('kind');
    const id = (request.nextUrl.searchParams.get('id') ?? '').trim();
    if (!z.string().uuid().safeParse(id).success) return NextResponse.json({ error: 'Invalid id' }, { status: 400 });
    const admin = createServiceClient();
    if (kind === 'rule') {
      const { data } = await admin.from('availability_rules').delete().eq('id', id).eq('tenant_id', ctx.tenantId).select('id').maybeSingle();
      if (!data) return NextResponse.json({ error: 'Working hours rule not found' }, { status: 404 });
    } else if (kind === 'holiday') {
      const { data } = await admin.from('availability_exceptions').delete().eq('id', id).eq('tenant_id', ctx.tenantId).select('id').maybeSingle();
      if (!data) return NextResponse.json({ error: 'Holiday block not found' }, { status: 404 });
    } else {
      return NextResponse.json({ error: 'Invalid kind' }, { status: 400 });
    }
    return NextResponse.json({ ok: true });
  } catch (err) {
    return toErrorResponse(err);
  }
}
