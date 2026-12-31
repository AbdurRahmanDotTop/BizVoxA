import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { requirePermission } from '@/lib/tenancy/context';
import { requireFeature } from '@/lib/billing/feature-access';
import { toErrorResponse } from '@/lib/auth/account';
import { createServiceClient } from '@/lib/supabase/service';
import { normalizeToE164 } from '@/lib/crm/routing-and-export';
import {
  computeBookingPayableMinor,
  generatePublicBookingToken,
} from '@/lib/booking/engine';
import { verifyBookingWindowAvailability } from '@/lib/booking/availability';
import { loadBookingAvailabilityContext } from '@/lib/booking/server-load';
import { syncBookingContact } from '@/lib/booking/contact-sync';
import { syncBookingToGoogleCalendar } from '@/lib/booking/google-calendar';
import { sendBookingNotifications } from '@/lib/booking/notifications';

const CreateBookingHoldSchema = z.object({
  serviceId: z.string().uuid(),
  resourceId: z.string().uuid().optional(),
  staffId: z.string().uuid().optional(),
  customerName: z.string().trim().min(2).max(160),
  customerPhone: z.string().trim().min(7).max(24),
  customerEmail: z.string().trim().email().max(160).optional().or(z.literal('')),
  notes: z.string().trim().max(500).optional(),
  startsAtIso: z.string().datetime(),
  quantity: z.number().int().min(1).max(100).default(1),
  idempotencyKey: z.string().trim().min(8).max(128),
  tenantTimezone: z.string().trim().min(3).max(64).default('Asia/Kolkata'),
});

export async function GET() {
  try {
    const ctx = await requirePermission('bookings:read');
    await requireFeature('whatsapp_booking', ctx.tenantId);
    const admin = createServiceClient();
    const [bookingsRes, servicesRes, resourcesRes, staffRes] = await Promise.all([
      admin
        .from('bookings')
        .select('id, service_id, resource_id, staff_id, customer_name, customer_phone_e164, customer_email, notes, starts_at, ends_at, tenant_timezone, status, quantity, price_minor, currency, hold_expires_at, external_calendar_event_id, calendar_sync_status, calendar_sync_error, created_at')
        .eq('tenant_id', ctx.tenantId)
        .order('starts_at', { ascending: true })
        .limit(200),
      admin
        .from('booking_services')
        .select('id, name, booking_kind, meeting_type, duration_minutes')
        .eq('tenant_id', ctx.tenantId),
      admin.from('resources').select('id, name, kind').eq('tenant_id', ctx.tenantId),
      admin.from('staff_members').select('id, display_name').eq('tenant_id', ctx.tenantId),
    ]);
    if (bookingsRes.error) return NextResponse.json({ error: 'Could not load bookings' }, { status: 500 });
    const svcMap = new Map((servicesRes.data ?? []).map((s) => [s.id, s]));
    const resMap = new Map((resourcesRes.data ?? []).map((r) => [r.id, r]));
    const staffMap = new Map((staffRes.data ?? []).map((s) => [s.id, s]));
    const enriched = (bookingsRes.data ?? []).map((b) => {
      const svc = svcMap.get(b.service_id);
      const res = b.resource_id ? resMap.get(b.resource_id) : null;
      const stf = b.staff_id ? staffMap.get(b.staff_id) : null;
      return {
        ...b,
        service_name: svc?.name ?? 'Booking',
        booking_kind: svc?.booking_kind ?? 'appointment',
        meeting_type: svc?.meeting_type ?? 'in_person',
        duration_minutes: svc?.duration_minutes ?? 30,
        resource_name: res?.name ?? null,
        resource_kind: res?.kind ?? null,
        staff_name: stf?.display_name ?? null,
      };
    });
    return NextResponse.json({ data: enriched });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function POST(request: NextRequest) {
  try {
    const ctx = await requirePermission('bookings:write');
    await requireFeature('whatsapp_booking', ctx.tenantId);
    const parsed = CreateBookingHoldSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json({ error: 'Invalid booking hold payload', issues: parsed.error.flatten().fieldErrors }, { status: 400 });
    }
    const phoneE164 = normalizeToE164(parsed.data.customerPhone, 'IN');
    if (!phoneE164) {
      return NextResponse.json({ error: 'Invalid phone number' }, { status: 400 });
    }

    const admin = createServiceClient();
    const [{ data: service, error: svcErr }, { data: tenantRow }] = await Promise.all([
      admin
        .from('booking_services')
        .select('id, name, booking_kind, meeting_type, price_minor, currency, duration_minutes, buffer_before_minutes, buffer_after_minutes, payment_mode, deposit_value, hold_ttl_minutes, is_active')
        .eq('tenant_id', ctx.tenantId)
        .eq('id', parsed.data.serviceId)
        .maybeSingle(),
      admin.from('tenants').select('name').eq('id', ctx.tenantId).single(),
    ]);

    if (svcErr || !service || !service.is_active) {
      return NextResponse.json({ error: 'Service not found or inactive' }, { status: 404 });
    }

    // Strict tenant ownership validation on resourceId / staffId
    let resourceName: string | null = null;
    if (parsed.data.resourceId) {
      const { data: rRow } = await admin.from('resources').select('id, name').eq('id', parsed.data.resourceId).eq('tenant_id', ctx.tenantId).eq('is_active', true).maybeSingle();
      if (!rRow) return NextResponse.json({ error: 'Selected resource does not belong to this workspace.' }, { status: 400 });
      resourceName = rRow.name;
    }
    let staffName: string | null = null;
    if (parsed.data.staffId) {
      const { data: sRow } = await admin.from('staff_members').select('id, display_name').eq('id', parsed.data.staffId).eq('tenant_id', ctx.tenantId).eq('is_active', true).maybeSingle();
      if (!sRow) return NextResponse.json({ error: 'Selected staff member does not belong to this workspace.' }, { status: 400 });
      staffName = sRow.display_name;
    }

    const startMs = Date.parse(parsed.data.startsAtIso);
    const endsAtIso = new Date(startMs + service.duration_minutes * 60_000).toISOString();

    const availCtx = await loadBookingAvailabilityContext({
      tenantId: ctx.tenantId,
      serviceId: service.id,
      windowStartIso: new Date(startMs - 6 * 3600_000).toISOString(),
      windowEndIso: new Date(startMs + (service.duration_minutes + 360) * 60_000).toISOString(),
      includeGoogleBusy: true,
    });

    const availCheck = verifyBookingWindowAvailability({
      startsAtIso: parsed.data.startsAtIso,
      durationMinutes: service.duration_minutes,
      bufferBeforeMinutes: service.buffer_before_minutes ?? 0,
      bufferAfterMinutes: service.buffer_after_minutes ?? 0,
      quantity: parsed.data.quantity,
      resourceId: parsed.data.resourceId ?? null,
      staffId: parsed.data.staffId ?? null,
      timeZone: parsed.data.tenantTimezone || availCtx.timeZone,
      rules: availCtx.rules,
      exceptions: availCtx.exceptions,
      candidateResources: availCtx.candidateResources,
      candidateStaff: availCtx.candidateStaff,
      activeBookings: availCtx.activeBookings,
      externalBusyIntervals: availCtx.externalBusyIntervals,
    });
    if (!availCheck.ok) {
      return NextResponse.json({ error: availCheck.reason, code: availCheck.code }, { status: 409 });
    }

    const holdExpiresAt = new Date(Date.now() + service.hold_ttl_minutes * 60_000).toISOString();
    const payableMinor = computeBookingPayableMinor({
      serviceUnitPriceMinor: service.price_minor,
      quantity: parsed.data.quantity,
      paymentMode: service.payment_mode,
      depositValue: service.deposit_value,
    });
    const { token, tokenHash } = generatePublicBookingToken();

    const contactSync = await syncBookingContact({
      tenantId: ctx.tenantId,
      name: parsed.data.customerName,
      phoneE164,
      email: parsed.data.customerEmail || null,
      bookingKind: (service as { booking_kind?: string }).booking_kind ?? 'appointment',
      meetingType: (service as { meeting_type?: string }).meeting_type ?? 'in_person',
    });

    const { data, error } = await admin
      .from('bookings')
      .insert({
        tenant_id: ctx.tenantId,
        service_id: service.id,
        resource_id: parsed.data.resourceId ?? null,
        staff_id: parsed.data.staffId ?? null,
        contact_id: contactSync.contactId ?? null,
        customer_name: parsed.data.customerName,
        customer_phone_e164: phoneE164,
        customer_email: parsed.data.customerEmail || null,
        notes: parsed.data.notes || null,
        starts_at: parsed.data.startsAtIso,
        ends_at: endsAtIso,
        tenant_timezone: parsed.data.tenantTimezone || availCtx.timeZone,
        status: payableMinor > 0 ? 'hold' : 'confirmed',
        quantity: parsed.data.quantity,
        price_minor: payableMinor,
        currency: service.currency,
        hold_expires_at: payableMinor > 0 ? holdExpiresAt : null,
        idempotency_key: parsed.data.idempotencyKey,
        public_token_hash: tokenHash,
      })
      .select('id, status, starts_at, ends_at, price_minor, currency, hold_expires_at, customer_email')
      .single();

    if (error) {
      if (error.code === '23P01' || error.code === '40P01' || error.code === '40001') {
        const msg = error.message?.includes('staff')
          ? 'That staff member was just booked for this time slot. Please choose another slot or staff.'
          : 'That seat/time slot was just reserved. Please pick another slot.';
        return NextResponse.json({ error: msg }, { status: 409 });
      }
      if (error.code === '23505') {
        return NextResponse.json({ error: 'Duplicate idempotency_key' }, { status: 409 });
      }
      return NextResponse.json({ error: 'Could not create booking hold' }, { status: 500 });
    }

    const calPromise =
      data.status === 'confirmed'
        ? syncBookingToGoogleCalendar({
            tenantId: ctx.tenantId,
            bookingId: data.id,
            action: 'upsert',
            summary: `${service.name} — ${parsed.data.customerName}`,
            description: `Ref: ${data.id.slice(0, 8).toUpperCase()}\nPhone: ${phoneE164}\n${resourceName ? `Resource: ${resourceName}\n` : ''}${staffName ? `Staff: ${staffName}` : ''}`,
            startsAtIso: data.starts_at,
            endsAtIso: data.ends_at,
            timeZone: parsed.data.tenantTimezone || availCtx.timeZone,
            attendeeEmail: parsed.data.customerEmail || null,
            attendeeName: parsed.data.customerName,
          })
        : Promise.resolve({ status: 'not_connected' as const });

    const notifPromise = sendBookingNotifications({
      tenantId: ctx.tenantId,
      bookingId: data.id,
      businessName: tenantRow?.name ?? 'BizVoxa',
      event: data.status === 'confirmed' ? 'confirmed' : 'created',
      bookingRef: data.id.slice(0, 8).toUpperCase(),
      bookingKind: (service as { booking_kind?: string }).booking_kind ?? 'appointment',
      meetingType: (service as { meeting_type?: string }).meeting_type ?? 'in_person',
      serviceName: service.name,
      customerName: parsed.data.customerName,
      customerPhoneE164: phoneE164,
      customerEmail: parsed.data.customerEmail || null,
      startsAtIso: data.starts_at,
      endsAtIso: data.ends_at,
      timeZone: parsed.data.tenantTimezone || availCtx.timeZone,
      resourceName,
      staffName,
      status: data.status,
      amountLabel: payableMinor === 0 ? 'Free' : `${service.currency} ${(payableMinor / 100).toFixed(2)}`,
    });

    const [calResult, notifResult] = await Promise.all([calPromise, notifPromise]);
    return NextResponse.json(
      { data, publicToken: token, contactSync, calendarSync: calResult, notifications: notifResult },
      { status: 201 }
    );
  } catch (err) {
    return toErrorResponse(err);
  }
}
