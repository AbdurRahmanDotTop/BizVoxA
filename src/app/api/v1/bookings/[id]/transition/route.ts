import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { requirePermission } from '@/lib/tenancy/context';
import { toErrorResponse } from '@/lib/auth/account';
import { createServiceClient } from '@/lib/supabase/service';
import { canTransitionBooking, type BookingStatus } from '@/lib/booking/engine';
import { syncBookingToGoogleCalendar } from '@/lib/booking/google-calendar';
import { sendBookingNotifications } from '@/lib/booking/notifications';

const TransitionBookingSchema = z.object({
  toStatus: z.enum([
    'draft',
    'hold',
    'pending_payment',
    'confirmed',
    'checked_in',
    'completed',
    'expired',
    'cancelled',
    'rescheduled',
    'no_show',
    'payment_failed',
    'refund_pending',
    'refunded',
  ]),
  reason: z.string().trim().max(500).optional(),
});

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

    const parsed = TransitionBookingSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json(
        { error: 'Invalid transition payload', issues: parsed.error.flatten().fieldErrors },
        { status: 400 }
      );
    }

    const admin = createServiceClient();
    const { data: booking, error: loadErr } = await admin
      .from('bookings')
      .select('id, tenant_id, service_id, resource_id, staff_id, customer_name, customer_phone_e164, customer_email, starts_at, ends_at, tenant_timezone, status, price_minor, currency, external_calendar_event_id')
      .eq('id', id)
      .eq('tenant_id', ctx.tenantId)
      .maybeSingle();

    if (loadErr) return NextResponse.json({ error: 'Could not load booking' }, { status: 500 });
    if (!booking) return NextResponse.json({ error: 'Booking not found' }, { status: 404 });

    const fromStatus = booking.status as BookingStatus;
    const toStatus = parsed.data.toStatus;
    if (!canTransitionBooking(fromStatus, toStatus)) {
      return NextResponse.json(
        { error: `Invalid booking status transition: ${fromStatus} -> ${toStatus}` },
        { status: 409 }
      );
    }

    const nowIso = new Date().toISOString();
    const { data: updated, error: updateErr } = await admin
      .from('bookings')
      .update({ status: toStatus, updated_at: nowIso })
      .eq('id', booking.id)
      .eq('tenant_id', ctx.tenantId)
      .select('id, status, updated_at')
      .single();

    if (updateErr || !updated) {
      if (updateErr?.code === '23P01') {
        return NextResponse.json({ error: 'Slot is now occupied by another booking.' }, { status: 409 });
      }
      return NextResponse.json({ error: 'Could not transition booking' }, { status: 500 });
    }

    await admin.from('booking_events').insert({
      booking_id: booking.id,
      tenant_id: ctx.tenantId,
      event_type: 'status_transition',
      from_status: fromStatus,
      to_status: toStatus,
      actor_user_id: ctx.userId,
      metadata: { reason: parsed.data.reason ?? null },
    });

    // Side effects for confirmed / completed / cancelled transitions: Google Calendar sync + Email & WhatsApp
    let calendarSync: unknown = null;
    let notifications: unknown = null;
    if (toStatus === 'confirmed' || toStatus === 'completed' || toStatus === 'cancelled') {
      const [{ data: svc }, { data: tenantRow }, { data: resRow }, { data: staffRow }] = await Promise.all([
        admin.from('booking_services').select('name, booking_kind, meeting_type').eq('id', booking.service_id).maybeSingle(),
        admin.from('tenants').select('name').eq('id', ctx.tenantId).maybeSingle(),
        booking.resource_id ? admin.from('resources').select('name').eq('id', booking.resource_id).maybeSingle() : Promise.resolve({ data: null }),
        booking.staff_id ? admin.from('staff_members').select('display_name').eq('id', booking.staff_id).maybeSingle() : Promise.resolve({ data: null }),
      ]);

      const notifEvent =
        toStatus === 'cancelled'
          ? 'cancelled'
          : toStatus === 'completed'
            ? 'completed'
            : 'confirmed';

      [calendarSync, notifications] = await Promise.all([
        toStatus === 'completed'
          ? Promise.resolve({ status: 'kept' as const })
          : syncBookingToGoogleCalendar({
              tenantId: ctx.tenantId,
              bookingId: booking.id,
              action: toStatus === 'cancelled' ? 'delete' : 'upsert',
              summary: `${svc?.name ?? 'Booking'} — ${booking.customer_name}`,
              description: `Ref: ${booking.id.slice(0, 8).toUpperCase()}\nPhone: ${booking.customer_phone_e164}`,
              startsAtIso: booking.starts_at,
              endsAtIso: booking.ends_at,
              timeZone: booking.tenant_timezone || 'Asia/Kolkata',
              attendeeEmail: booking.customer_email,
              attendeeName: booking.customer_name,
              existingEventId: booking.external_calendar_event_id,
            }),
        sendBookingNotifications({
          tenantId: ctx.tenantId,
          bookingId: booking.id,
          businessName: tenantRow?.name ?? 'BizVoxa',
          event: notifEvent,
          bookingRef: booking.id.slice(0, 8).toUpperCase(),
          bookingKind: svc?.booking_kind ?? 'appointment',
          meetingType: svc?.meeting_type ?? 'in_person',
          serviceName: svc?.name ?? 'Booking',
          customerName: booking.customer_name,
          customerPhoneE164: booking.customer_phone_e164,
          customerEmail: booking.customer_email,
          startsAtIso: booking.starts_at,
          endsAtIso: booking.ends_at,
          timeZone: booking.tenant_timezone || 'Asia/Kolkata',
          resourceName: resRow?.name ?? null,
          staffName: staffRow?.display_name ?? null,
          status: toStatus,
          amountLabel: Number(booking.price_minor) === 0 ? 'Free' : `${booking.currency} ${(Number(booking.price_minor) / 100).toFixed(2)}`,
          customNote: parsed.data.reason,
        }),
      ]);
    }

    return NextResponse.json({ ok: true, data: updated, calendarSync, notifications });
  } catch (err) {
    return toErrorResponse(err);
  }
}
