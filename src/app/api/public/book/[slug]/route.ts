import crypto from 'node:crypto';
import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { createServiceClient } from '@/lib/supabase/service';
import { normalizeToE164 } from '@/lib/crm/routing-and-export';
import { computeBookingPayableMinor, generatePublicBookingToken } from '@/lib/booking/engine';
import {
  buildBookingConfirmationMessage,
  buildWhatsAppShareUrl,
  parseBookingPageConfig,
} from '@/lib/booking/share';
import { verifyBookingWindowAvailability } from '@/lib/booking/availability';
import { loadBookingAvailabilityContext } from '@/lib/booking/server-load';
import { syncBookingContact } from '@/lib/booking/contact-sync';
import { syncBookingToGoogleCalendar } from '@/lib/booking/google-calendar';
import { sendBookingNotifications } from '@/lib/booking/notifications';
import { createTenantCheckoutForPurpose, listSafeTenantPaymentOptions } from '@/lib/commerce/order-server';
import { buildSiteUrl } from '@/lib/config/site-url';
import { checkRateLimit, getClientIp, rateLimitResponse } from '@/lib/rate-limit';

const PublicBookSchema = z.object({
  serviceId: z.string().uuid(),
  resourceId: z.string().uuid().optional(),
  staffId: z.string().uuid().optional(),
  customerName: z.string().trim().min(2, 'Full name is required (min 2 characters).').max(160),
  customerPhone: z.string().trim().min(7, 'Phone number is required.').max(24),
  customerEmail: z.string().trim().email('Please enter a valid email address.').max(160),
  company: z.string().trim().max(160).optional(),
  notes: z.string().trim().max(500).optional(),
  startsAtIso: z.string().datetime(),
  // Strictly 1 seat per public booking — multi-seat payloads are rejected!
  quantity: z.literal(1, { error: 'Each booking is limited to 1 seat.' }).default(1),
  idempotencyKey: z.string().trim().min(8).max(128).optional(),
  connectionId: z.string().uuid().optional(),
  offlineReferenceNote: z.string().trim().max(400).optional(),
});

function hasLiveSupabase(): boolean {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? '';
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY ?? '';
  return Boolean(url && key && !url.includes('placeholder.supabase.co'));
}

/**
 * Public Business Booking API (`/api/public/book/[slug]`).
 * Shares the EXACT same PostgreSQL `booking_services`, `resources`, `staff_members`,
 * `availability_rules`, `availability_exceptions`, and atomic GiST exclusion guards
 * (`23P01` on BOTH `resource_id` and `staff_id`) as WhatsApp & dashboard bookings.
 */
export async function GET(
  _request: NextRequest,
  context: { params: Promise<{ slug: string }> }
) {
  const { slug } = await context.params;
  if (!hasLiveSupabase()) {
    return NextResponse.json({ found: false, services: [], resources: [], staff: [], locations: [] });
  }

  const admin = createServiceClient();
  const { data: tenant } = await admin
    .from('tenants')
    .select('id, name, slug, status')
    .eq('slug', slug)
    .in('status', ['active', 'trialing'])
    .maybeSingle();

  if (!tenant) {
    return NextResponse.json({ found: false, error: 'Business booking page not found.' }, { status: 404 });
  }

  const [servicesRes, resourcesRes, staffRes, locationsRes, rulesRes, settingsRes, waRes] = await Promise.all([
    admin
      .from('booking_services')
      .select('id, name, description, price_minor, currency, duration_minutes, payment_mode, deposit_value, booking_kind, meeting_type')
      .eq('tenant_id', tenant.id)
      .eq('is_active', true)
      .order('created_at', { ascending: true }),
    admin
      .from('resources')
      .select('id, name, kind, capacity, location_id')
      .eq('tenant_id', tenant.id)
      .eq('is_active', true)
      .order('name', { ascending: true }),
    admin
      .from('staff_members')
      .select('id, display_name, role_title, location_id')
      .eq('tenant_id', tenant.id)
      .eq('is_active', true)
      .order('display_name', { ascending: true }),
    admin
      .from('locations')
      .select('id, name, address, timezone')
      .eq('tenant_id', tenant.id)
      .eq('is_active', true),
    admin
      .from('availability_rules')
      .select('weekday')
      .eq('tenant_id', tenant.id)
      .is('resource_id', null)
      .is('staff_id', null),
    admin
      .from('tenant_settings')
      .select('booking_config, business_phone_e164, timezone')
      .eq('tenant_id', tenant.id)
      .maybeSingle(),
    admin
      .from('wa_connections')
      .select('display_phone_number')
      .eq('tenant_id', tenant.id)
      .eq('status', 'connected')
      .limit(1)
      .maybeSingle(),
  ]);

  const bookingConfig = parseBookingPageConfig(settingsRes.data?.booking_config);
  const whatsappNumber =
    bookingConfig.whatsappNumber ||
    waRes.data?.display_phone_number ||
    settingsRes.data?.business_phone_e164 ||
    '';

  const services = (servicesRes.data ?? []).filter((s) => {
    const kind = (s as { booking_kind?: string }).booking_kind ?? 'appointment';
    if (kind === 'meeting' && !bookingConfig.allowMeetings) return false;
    if (kind === 'appointment' && !bookingConfig.allowAppointments) return false;
    return true;
  });

  const configuredDays = Array.from(new Set((rulesRes.data ?? []).map((r) => r.weekday))).sort();
  const workingDays = configuredDays.length > 0 ? configuredDays : [1, 2, 3, 4, 5, 6];
  const paymentOptions = await listSafeTenantPaymentOptions(admin, tenant.id);

  return NextResponse.json({
    found: true,
    business: {
      name: tenant.name,
      slug: tenant.slug,
      timezone: settingsRes.data?.timezone ?? 'Asia/Kolkata',
      workingDays,
      bookingConfig,
      whatsappNumber,
      shopUrl: buildSiteUrl(`/shop/${tenant.slug}`, _request.headers.get('origin') ?? undefined),
      waBookingUrl: whatsappNumber
        ? buildWhatsAppShareUrl({ phone: whatsappNumber, message: 'BOOK' })
        : null,
    },
    services,
    resources: resourcesRes.data ?? [],
    staff: staffRes.data ?? [],
    locations: locationsRes.data ?? [],
    paymentOptions,
  });
}

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ slug: string }> }
) {
  if (!hasLiveSupabase()) {
    return NextResponse.json({ error: 'Booking engine unavailable' }, { status: 503 });
  }
  const { slug } = await context.params;
  const ip = getClientIp(request);
  const rl = checkRateLimit(`public-book:${ip}:${slug}`, { limit: 10, windowMs: 60_000 });
  if (!rl.success) {
    return rateLimitResponse(rl);
  }
  const parsed = PublicBookSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Please complete Full Name, valid Phone Number, valid Email Address, and Time Slot.', issues: parsed.error.flatten().fieldErrors },
      { status: 400 }
    );
  }

  const phoneE164 = normalizeToE164(parsed.data.customerPhone, 'IN');
  if (!phoneE164) {
    return NextResponse.json({ error: 'Enter a valid phone number (e.g. +91 9876543210).' }, { status: 400 });
  }

  const admin = createServiceClient();
  const { data: tenant } = await admin
    .from('tenants')
    .select('id, name, slug, status')
    .eq('slug', slug)
    .in('status', ['active', 'trialing'])
    .maybeSingle();

  if (!tenant) {
    return NextResponse.json({ error: 'Business booking page not found.' }, { status: 404 });
  }

  const [{ data: service }, { data: settingsRow }, { data: waRow }] = await Promise.all([
    admin
      .from('booking_services')
      .select('id, name, booking_kind, meeting_type, price_minor, currency, duration_minutes, buffer_before_minutes, buffer_after_minutes, payment_mode, deposit_value, hold_ttl_minutes, is_active')
      .eq('tenant_id', tenant.id)
      .eq('id', parsed.data.serviceId)
      .maybeSingle(),
    admin.from('tenant_settings').select('booking_config, business_phone_e164, timezone').eq('tenant_id', tenant.id).maybeSingle(),
    admin.from('wa_connections').select('display_phone_number').eq('tenant_id', tenant.id).eq('status', 'connected').limit(1).maybeSingle(),
  ]);

  if (!service || !service.is_active) {
    return NextResponse.json({ error: 'Selected service is unavailable.' }, { status: 404 });
  }

  const tz = settingsRow?.timezone || 'Asia/Kolkata';

  // Strict cross-tenant injection guards for BOTH resourceId AND staffId
  let resourceName: string | null = null;
  if (parsed.data.resourceId) {
    const { data: resRow } = await admin
      .from('resources')
      .select('id, name')
      .eq('id', parsed.data.resourceId)
      .eq('tenant_id', tenant.id)
      .eq('is_active', true)
      .maybeSingle();
    if (!resRow) return NextResponse.json({ error: 'Selected seat/room is invalid.' }, { status: 400 });
    resourceName = resRow.name;
  }
  let staffName: string | null = null;
  if (parsed.data.staffId) {
    const { data: stfRow } = await admin
      .from('staff_members')
      .select('id, display_name')
      .eq('id', parsed.data.staffId)
      .eq('tenant_id', tenant.id)
      .eq('is_active', true)
      .maybeSingle();
    if (!stfRow) return NextResponse.json({ error: 'Selected staff member is invalid.' }, { status: 400 });
    staffName = stfRow.display_name;
  }

  const startMs = Date.parse(parsed.data.startsAtIso);
  if (!Number.isFinite(startMs) || startMs < Date.now() - 60_000) {
    return NextResponse.json({ error: 'Please select a future booking time slot.' }, { status: 400 });
  }

  // Final real-time availability verification before inserting (rules, holidays, bookings, capacity, GCal)
  const availCtx = await loadBookingAvailabilityContext({
    tenantId: tenant.id,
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
    timeZone: tz,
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

  const endsAtIso = new Date(startMs + service.duration_minutes * 60_000).toISOString();
  const holdExpiresAt = new Date(Date.now() + service.hold_ttl_minutes * 60_000).toISOString();
  const payableMinor = computeBookingPayableMinor({
    serviceUnitPriceMinor: service.price_minor,
    quantity: parsed.data.quantity,
    paymentMode: service.payment_mode,
    depositValue: service.deposit_value,
  });
  const { token, tokenHash } = generatePublicBookingToken();

  // Deduplicating Contact upsert + auto-tagging (`Booking`, `Appointment`/`Meeting`, mode)
  const contactSync = await syncBookingContact({
    tenantId: tenant.id,
    name: parsed.data.customerName,
    phoneE164,
    email: parsed.data.customerEmail,
    company: parsed.data.company || null,
    bookingKind: (service as { booking_kind?: string }).booking_kind ?? 'appointment',
    meetingType: (service as { meeting_type?: string }).meeting_type ?? 'in_person',
  });

  const { data: booking, error } = await admin
    .from('bookings')
    .insert({
      tenant_id: tenant.id,
      service_id: service.id,
      resource_id: parsed.data.resourceId ?? null,
      staff_id: parsed.data.staffId ?? null,
      contact_id: contactSync.contactId ?? null,
      customer_name: parsed.data.customerName,
      customer_phone_e164: phoneE164,
      customer_email: parsed.data.customerEmail,
      notes: parsed.data.notes || null,
      starts_at: parsed.data.startsAtIso,
      ends_at: endsAtIso,
      tenant_timezone: tz,
      status: payableMinor > 0 ? 'hold' : 'confirmed',
      quantity: parsed.data.quantity,
      price_minor: payableMinor,
      currency: service.currency,
      hold_expires_at: payableMinor > 0 ? holdExpiresAt : null,
      idempotency_key: parsed.data.idempotencyKey ?? `pub-${tenant.id}-${crypto.randomUUID()}`,
      public_token_hash: tokenHash,
    })
    .select('id, status, starts_at, ends_at, price_minor, currency, hold_expires_at, customer_email')
    .single();

  if (error) {
    if (error.code === '23P01' || error.code === '40P01' || error.code === '40001') {
      const msg = error.message?.includes('staff')
        ? 'That staff member was just reserved for this slot. Please pick another time or staff member.'
        : 'That seat/time slot was just reserved. Please pick another slot.';
      return NextResponse.json({ error: msg }, { status: 409 });
    }
    if (error.code === '23505') {
      return NextResponse.json({ error: 'Duplicate booking request.' }, { status: 409 });
    }
    return NextResponse.json({ error: 'Could not create booking.' }, { status: 500 });
  }

  const bookingConfig = parseBookingPageConfig(settingsRow?.booking_config);
  const waNum = bookingConfig.whatsappNumber || waRow?.display_phone_number || settingsRow?.business_phone_e164 || '';
  const startsAtLabel = new Date(parsed.data.startsAtIso).toLocaleString('en-IN', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: tz,
  }) + ` (${tz})`;
  const amountLabel = payableMinor === 0 ? 'Free' : `${booking.currency} ${(payableMinor / 100).toFixed(2)}`;
  const bookingRef = booking.id.slice(0, 8).toUpperCase();
  const bookingKind = (service as { booking_kind?: string }).booking_kind ?? 'appointment';
  const meetingType = (service as { meeting_type?: string }).meeting_type ?? 'in_person';
  const trackingUrl = buildSiteUrl(`/track/${bookingRef}`, request.headers.get('origin') ?? undefined);

  // If paid booking and customer selected a tenant payment gateway (or online gateway exists), create real checkout session!
  let checkout: unknown = null;
  if (payableMinor > 0 && parsed.data.connectionId) {
    const payRes = await createTenantCheckoutForPurpose({
      admin,
      tenantId: tenant.id,
      purposeType: 'booking',
      purposeId: booking.id,
      amountMinor: payableMinor,
      currency: booking.currency,
      connectionId: parsed.data.connectionId,
      customerName: parsed.data.customerName,
      customerEmail: parsed.data.customerEmail,
      customerPhone: phoneE164,
      description: `${service.name} (${bookingRef})`,
      offlineReferenceNote: parsed.data.offlineReferenceNote,
      requestOrigin: request.headers.get('origin'),
    });
    if (!('error' in payRes)) {
      checkout = payRes;
      await admin
        .from('booking_payments')
        .upsert({ booking_id: booking.id, intent_id: payRes.intentId }, { onConflict: 'booking_id,intent_id' });
    }
  }

  // Auto-send Email + WhatsApp confirmation AND sync Google Calendar when confirmed
  const [notifResult, calResult] = await Promise.all([
    sendBookingNotifications({
      tenantId: tenant.id,
      bookingId: booking.id,
      businessName: tenant.name,
      event: booking.status === 'confirmed' ? 'confirmed' : 'created',
      bookingRef,
      bookingKind,
      meetingType,
      serviceName: service.name,
      customerName: parsed.data.customerName,
      customerPhoneE164: phoneE164,
      customerEmail: parsed.data.customerEmail,
      startsAtIso: booking.starts_at,
      endsAtIso: booking.ends_at,
      timeZone: tz,
      resourceName,
      staffName,
      status: booking.status,
      amountLabel,
      customNote: bookingConfig.confirmationMessage,
    }),
    booking.status === 'confirmed'
      ? syncBookingToGoogleCalendar({
          tenantId: tenant.id,
          bookingId: booking.id,
          action: 'upsert',
          summary: `${service.name} — ${parsed.data.customerName}`,
          description: `Ref: ${bookingRef}\nType: ${bookingKind}\nPhone: ${phoneE164}\nEmail: ${parsed.data.customerEmail}\n${resourceName ? `Resource: ${resourceName}\n` : ''}${staffName ? `Staff: ${staffName}` : ''}`,
          startsAtIso: booking.starts_at,
          endsAtIso: booking.ends_at,
          timeZone: tz,
          attendeeEmail: parsed.data.customerEmail,
          attendeeName: parsed.data.customerName,
        })
      : Promise.resolve({ status: 'not_connected' as const }),
  ]);

  const confirmMsg = buildBookingConfirmationMessage({
    businessName: tenant.name,
    bookingRef,
    customerName: parsed.data.customerName,
    serviceName: service.name,
    bookingKind,
    startsAtLabel,
    status: booking.status,
    amountLabel,
    customNote: [
      resourceName ? `Seat/Room: ${resourceName}` : null,
      staffName ? `Staff: ${staffName}` : null,
      bookingConfig.confirmationMessage,
    ]
      .filter(Boolean)
      .join('\n'),
  });

  return NextResponse.json(
    {
      ok: true,
      data: {
        ...booking,
        service_name: service.name,
        booking_kind: bookingKind,
        meeting_type: meetingType,
        resource_name: resourceName,
        staff_name: staffName,
      },
      confirmationMessage: bookingConfig.confirmationMessage,
      whatsappShareUrl: buildWhatsAppShareUrl({ phone: waNum || null, message: confirmMsg }),
      notifications: notifResult,
      calendarSync: calResult,
      contactSync: { synced: contactSync.synced, created: contactSync.created, tagsAssigned: contactSync.tagsAssigned },
      publicToken: token,
      trackingUrl,
      checkout,
    },
    { status: 201 }
  );
}
