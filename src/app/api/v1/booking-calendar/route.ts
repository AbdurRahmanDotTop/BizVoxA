import { NextResponse } from 'next/server';
import { requirePermission } from '@/lib/tenancy/context';
import { requireFeature } from '@/lib/billing/feature-access';
import { toErrorResponse } from '@/lib/auth/account';
import { createServiceClient } from '@/lib/supabase/service';
import {
  disconnectGoogleCalendar,
  getGoogleCalendarStatus,
  syncBookingToGoogleCalendar,
} from '@/lib/booking/google-calendar';

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const ctx = await requirePermission('bookings:read');
    await requireFeature('whatsapp_booking', ctx.tenantId);
    const status = await getGoogleCalendarStatus(ctx.tenantId);
    return NextResponse.json(status);
  } catch (err) {
    return toErrorResponse(err);
  }
}

/** Manually syncs upcoming confirmed bookings that are missing or failed in Google Calendar. */
export async function POST() {
  try {
    const ctx = await requirePermission('bookings:configure');
    await requireFeature('whatsapp_booking', ctx.tenantId);
    const status = await getGoogleCalendarStatus(ctx.tenantId);
    if (!status.connected) {
      return NextResponse.json(
        { error: 'Connect Google Calendar before syncing bookings.' },
        { status: 400 }
      );
    }

    const admin = createServiceClient();
    const { data: upcoming } = await admin
      .from('bookings')
      .select('id, service_id, resource_id, staff_id, customer_name, customer_phone_e164, customer_email, starts_at, ends_at, tenant_timezone, external_calendar_event_id, calendar_sync_status')
      .eq('tenant_id', ctx.tenantId)
      .eq('status', 'confirmed')
      .gte('ends_at', new Date().toISOString())
      .in('calendar_sync_status', ['not_connected', 'pending', 'error'])
      .limit(25);

    const { data: svcs } = await admin
      .from('booking_services')
      .select('id, name')
      .eq('tenant_id', ctx.tenantId);
    const svcMap = new Map((svcs ?? []).map((s) => [s.id, s.name]));

    let syncedCount = 0;
    let errorCount = 0;
    for (const b of upcoming ?? []) {
      const r = await syncBookingToGoogleCalendar({
        tenantId: ctx.tenantId,
        bookingId: b.id,
        action: 'upsert',
        summary: `${svcMap.get(b.service_id) ?? 'Booking'} — ${b.customer_name}`,
        description: `Ref: ${b.id.slice(0, 8).toUpperCase()}\nPhone: ${b.customer_phone_e164}`,
        startsAtIso: b.starts_at,
        endsAtIso: b.ends_at,
        timeZone: b.tenant_timezone || 'Asia/Kolkata',
        attendeeEmail: b.customer_email,
        attendeeName: b.customer_name,
        existingEventId: b.external_calendar_event_id,
      });
      if (r.status === 'synced') syncedCount++;
      else if (r.status === 'error') errorCount++;
    }

    return NextResponse.json({
      ok: true,
      syncedCount,
      errorCount,
      status: await getGoogleCalendarStatus(ctx.tenantId),
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function DELETE() {
  try {
    const ctx = await requirePermission('bookings:configure');
    await requireFeature('whatsapp_booking', ctx.tenantId);
    await disconnectGoogleCalendar(ctx.tenantId);
    const admin = createServiceClient();
    await admin.from('audit_logs').insert({
      tenant_id: ctx.tenantId,
      actor_user_id: ctx.userId,
      action: 'google_calendar.disconnected',
      target_type: 'meeting_integrations',
      target_id: ctx.tenantId,
      metadata: {},
    });
    return NextResponse.json({ ok: true, status: await getGoogleCalendarStatus(ctx.tenantId) });
  } catch (err) {
    return toErrorResponse(err);
  }
}
