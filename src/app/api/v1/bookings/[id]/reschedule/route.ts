import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { requirePermission } from '@/lib/tenancy/context';
import { toErrorResponse } from '@/lib/auth/account';
import { createServiceClient } from '@/lib/supabase/service';
import { verifyBookingWindowAvailability } from '@/lib/booking/availability';
import { loadBookingAvailabilityContext } from '@/lib/booking/server-load';
import { syncBookingToGoogleCalendar } from '@/lib/booking/google-calendar';
import { sendBookingNotifications } from '@/lib/booking/notifications';

const RescheduleSchema = z.object({
  startsAtIso: z.string().datetime(),
  resourceId: z.string().uuid().nullable().optional(),
  staffId: z.string().uuid().nullable().optional(),
  reason: z.string().trim().max(400).optional(),
});

/**
 * Atomic Booking Reschedule Endpoint (`/api/v1/bookings/[id]/reschedule`).
 * Validates ownership, re-checks real-time availability (rules, holidays, GCal,
 * seats & staff), updates the existing booking atomically (PostgreSQL GiST
 * guards both `resource_id` and `staff_id`), updates Google Calendar event, and
 * notifies the customer via Email & WhatsApp.
 */
export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const ctx = await requirePermission('bookings:write');
    const { id } = await context.params;
    if (!z.string().uuid().safeParse(id).success) {
      return NextResponse.json({ error: 'Invalid booking id' }, { status: 400 });
    }
    const parsed = RescheduleSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json({ error: 'Invalid reschedule payload', issues: parsed.error.flatten().fieldErrors }, { status: 400 });
    }

    const startMs = Date.parse(parsed.data.startsAtIso);
    if (!Number.isFinite(startMs) || startMs < Date.now() - 60_000) {
      return NextResponse.json({ error: 'Please select a future date/time slot.' }, { status: 400 });
    }

    const admin = createServiceClient();
    const { data: existing } = await admin
      .from('bookings')
      .select('id, tenant_id, service_id, resource_id, staff_id, customer_name, customer_phone_e164, customer_email, starts_at, ends_at, tenant_timezone, status, quantity, price_minor, currency, external_calendar_event_id')
      .eq('id', id)
      .eq('tenant_id', ctx.tenantId)
      .maybeSingle();

    if (!existing) return NextResponse.json({ error: 'Booking not found' }, { status: 404 });
    if (['cancelled', 'expired', 'completed', 'refunded'].includes(existing.status)) {
      return NextResponse.json({ error: `Cannot reschedule a ${existing.status} booking.` }, { status: 409 });
    }

    const [{ data: service }, { data: tenantRow }] = await Promise.all([
      admin
        .from('booking_services')
        .select('id, name, booking_kind, meeting_type, duration_minutes, buffer_before_minutes, buffer_after_minutes')
        .eq('id', existing.service_id)
        .eq('tenant_id', ctx.tenantId)
        .single(),
      admin.from('tenants').select('name').eq('id', ctx.tenantId).single(),
    ]);
    if (!service) return NextResponse.json({ error: 'Booking service missing.' }, { status: 404 });

    const targetResourceId = parsed.data.resourceId !== undefined ? parsed.data.resourceId : existing.resource_id;
    const targetStaffId = parsed.data.staffId !== undefined ? parsed.data.staffId : existing.staff_id;
    const endsAtIso = new Date(startMs + service.duration_minutes * 60_000).toISOString();

    // Enforce strict tenant ownership on new resourceId / staffId
    if (targetResourceId) {
      const { data: rRow } = await admin.from('resources').select('id').eq('id', targetResourceId).eq('tenant_id', ctx.tenantId).maybeSingle();
      if (!rRow) return NextResponse.json({ error: 'Selected seat/room does not belong to this workspace.' }, { status: 400 });
    }
    if (targetStaffId) {
      const { data: sRow } = await admin.from('staff_members').select('id').eq('id', targetStaffId).eq('tenant_id', ctx.tenantId).maybeSingle();
      if (!sRow) return NextResponse.json({ error: 'Selected staff member does not belong to this workspace.' }, { status: 400 });
    }

    const availCtx = await loadBookingAvailabilityContext({
      tenantId: ctx.tenantId,
      serviceId: service.id,
      windowStartIso: new Date(startMs - 6 * 3600_000).toISOString(),
      windowEndIso: new Date(startMs + (service.duration_minutes + 360) * 60_000).toISOString(),
      includeGoogleBusy: true,
    });

    const check = verifyBookingWindowAvailability({
      startsAtIso: parsed.data.startsAtIso,
      durationMinutes: service.duration_minutes,
      bufferBeforeMinutes: service.buffer_before_minutes ?? 0,
      bufferAfterMinutes: service.buffer_after_minutes ?? 0,
      quantity: existing.quantity,
      resourceId: targetResourceId,
      staffId: targetStaffId,
      timeZone: availCtx.timeZone,
      rules: availCtx.rules,
      exceptions: availCtx.exceptions,
      candidateResources: availCtx.candidateResources,
      candidateStaff: availCtx.candidateStaff,
      activeBookings: availCtx.activeBookings,
      externalBusyIntervals: availCtx.externalBusyIntervals,
      excludeBookingId: existing.id,
    });

    if (!check.ok) {
      return NextResponse.json({ error: check.reason, code: check.code }, { status: 409 });
    }

    const { data: updated, error: updErr } = await admin
      .from('bookings')
      .update({
        starts_at: parsed.data.startsAtIso,
        ends_at: endsAtIso,
        resource_id: targetResourceId,
        staff_id: targetStaffId,
        updated_at: new Date().toISOString(),
      })
      .eq('id', existing.id)
      .eq('tenant_id', ctx.tenantId)
      .select('id, status, starts_at, ends_at, resource_id, staff_id, external_calendar_event_id')
      .single();

    if (updErr) {
      if (updErr.code === '23P01' || updErr.code === '40P01' || updErr.code === '40001') {
        return NextResponse.json({ error: 'Selected seat, room, or staff member was just booked. Please pick another slot.' }, { status: 409 });
      }
      return NextResponse.json({ error: 'Could not reschedule booking.' }, { status: 500 });
    }

    await admin.from('booking_events').insert({
      booking_id: existing.id,
      tenant_id: ctx.tenantId,
      event_type: 'rescheduled',
      from_status: existing.status,
      to_status: updated.status,
      actor_user_id: ctx.userId,
      metadata: {
        previous_starts_at: existing.starts_at,
        new_starts_at: parsed.data.startsAtIso,
        reason: parsed.data.reason ?? null,
      },
    });

    const resourceName = targetResourceId
      ? availCtx.allResources.find((r) => r.id === targetResourceId)?.name ?? null
      : null;
    const staffName = targetStaffId
      ? availCtx.allStaff.find((s) => s.id === targetStaffId)?.display_name ?? null
      : null;

    const [calResult, notifResult] = await Promise.all([
      existing.external_calendar_event_id || updated.status === 'confirmed'
        ? syncBookingToGoogleCalendar({
            tenantId: ctx.tenantId,
            bookingId: existing.id,
            action: 'upsert',
            summary: `${service.name} — ${existing.customer_name}`,
            description: `Ref: ${existing.id.slice(0, 8).toUpperCase()}\nRescheduled slot\nPhone: ${existing.customer_phone_e164}\n${resourceName ? `Resource: ${resourceName}\n` : ''}${staffName ? `Staff: ${staffName}` : ''}`,
            startsAtIso: updated.starts_at,
            endsAtIso: updated.ends_at,
            timeZone: existing.tenant_timezone || availCtx.timeZone,
            attendeeEmail: existing.customer_email,
            attendeeName: existing.customer_name,
            existingEventId: existing.external_calendar_event_id,
          })
        : Promise.resolve({ status: 'not_connected' as const }),
      sendBookingNotifications({
        tenantId: ctx.tenantId,
        bookingId: existing.id,
        businessName: tenantRow?.name ?? 'BizVoxa',
        event: 'rescheduled',
        bookingRef: existing.id.slice(0, 8).toUpperCase(),
        bookingKind: (service as { booking_kind?: string }).booking_kind ?? 'appointment',
        meetingType: (service as { meeting_type?: string }).meeting_type ?? 'in_person',
        serviceName: service.name,
        customerName: existing.customer_name,
        customerPhoneE164: existing.customer_phone_e164,
        customerEmail: existing.customer_email,
        startsAtIso: updated.starts_at,
        endsAtIso: updated.ends_at,
        timeZone: existing.tenant_timezone || availCtx.timeZone,
        resourceName,
        staffName,
        status: updated.status,
        amountLabel: Number(existing.price_minor) === 0 ? 'Free' : `${existing.currency} ${(Number(existing.price_minor) / 100).toFixed(2)}`,
        customNote: parsed.data.reason,
      }),
    ]);

    return NextResponse.json({ ok: true, data: updated, calendarSync: calResult, notifications: notifResult });
  } catch (err) {
    return toErrorResponse(err);
  }
}
