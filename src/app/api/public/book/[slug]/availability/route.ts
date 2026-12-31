import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { createServiceClient } from '@/lib/supabase/service';
import { computeAvailableSlotsForDate } from '@/lib/booking/availability';
import { getDayUtcWindow, loadBookingAvailabilityContext } from '@/lib/booking/server-load';

export const dynamic = 'force-dynamic';

/**
 * Real-time public availability endpoint (`/api/public/book/[slug]/availability`).
 * Returns ONLY available slots and ONLY available seats/rooms/staff for that date
 * & service — respecting Mon–Sun working hours, holidays/blocked slots, existing
 * active bookings, resource capacity, service assignments, and Google Calendar FreeBusy.
 */
export async function GET(
  request: NextRequest,
  context: { params: Promise<{ slug: string }> }
) {
  const { slug } = await context.params;
  const serviceId = request.nextUrl.searchParams.get('serviceId') ?? '';
  const dateIso = request.nextUrl.searchParams.get('date') ?? '';
  const excludeBookingId = request.nextUrl.searchParams.get('excludeBookingId') ?? undefined;
  const qtyRaw = Number(request.nextUrl.searchParams.get('quantity') ?? '1');
  const quantity = Number.isFinite(qtyRaw) ? Math.max(1, Math.min(20, Math.round(qtyRaw))) : 1;

  if (!z.string().uuid().safeParse(serviceId).success) {
    return NextResponse.json({ error: 'Valid serviceId is required.' }, { status: 400 });
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateIso)) {
    return NextResponse.json({ error: 'Valid date (YYYY-MM-DD) is required.' }, { status: 400 });
  }

  const admin = createServiceClient();
  const { data: tenant } = await admin
    .from('tenants')
    .select('id, status')
    .eq('slug', slug)
    .in('status', ['active', 'trialing'])
    .maybeSingle();

  if (!tenant) {
    return NextResponse.json({ error: 'Business booking page not found.' }, { status: 404 });
  }

  const { data: service } = await admin
    .from('booking_services')
    .select('id, duration_minutes, buffer_before_minutes, buffer_after_minutes, is_active')
    .eq('tenant_id', tenant.id)
    .eq('id', serviceId)
    .eq('is_active', true)
    .maybeSingle();

  if (!service) {
    return NextResponse.json({ error: 'Selected service not found or inactive.' }, { status: 404 });
  }

  const { data: settingsRow } = await admin
    .from('tenant_settings')
    .select('timezone')
    .eq('tenant_id', tenant.id)
    .maybeSingle();
  const tz = settingsRow?.timezone || 'Asia/Kolkata';
  const { windowStartIso, windowEndIso } = getDayUtcWindow(dateIso, tz);

  const ctx = await loadBookingAvailabilityContext({
    tenantId: tenant.id,
    serviceId: service.id,
    windowStartIso,
    windowEndIso,
    includeGoogleBusy: true,
  });

  const computed = computeAvailableSlotsForDate({
    isoDate: dateIso,
    timeZone: ctx.timeZone,
    durationMinutes: service.duration_minutes,
    bufferBeforeMinutes: service.buffer_before_minutes ?? 0,
    bufferAfterMinutes: service.buffer_after_minutes ?? 0,
    quantity,
    rules: ctx.rules,
    exceptions: ctx.exceptions,
    candidateResources: ctx.candidateResources,
    candidateStaff: ctx.candidateStaff,
    activeBookings: ctx.activeBookings,
    externalBusyIntervals: ctx.externalBusyIntervals,
    excludeBookingId: excludeBookingId && z.string().uuid().safeParse(excludeBookingId).success ? excludeBookingId : undefined,
  });

  return NextResponse.json({
    ...computed,
    timeZone: ctx.timeZone,
    resources: ctx.candidateResources.map((r) => ({ id: r.id, name: r.name, kind: r.kind, capacity: r.capacity })),
    staff: ctx.candidateStaff.map((s) => ({ id: s.id, display_name: s.display_name, role_title: s.role_title ?? null })),
  });
}
