import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { requirePermission } from '@/lib/tenancy/context';
import { toErrorResponse } from '@/lib/auth/account';
import { createServiceClient } from '@/lib/supabase/service';
import { canTransitionBooking, type BookingStatus } from '@/lib/booking/engine';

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
      .select('id, tenant_id, status')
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

    return NextResponse.json({ ok: true, data: updated });
  } catch (err) {
    return toErrorResponse(err);
  }
}
