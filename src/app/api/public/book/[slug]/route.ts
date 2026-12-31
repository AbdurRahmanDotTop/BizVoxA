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

const PublicBookSchema = z.object({
  serviceId: z.string().uuid(),
  resourceId: z.string().uuid().optional(),
  staffId: z.string().uuid().optional(),
  customerName: z.string().trim().min(2).max(160),
  customerPhone: z.string().trim().min(7).max(24),
  startsAtIso: z.string().datetime(),
  quantity: z.number().int().min(1).max(20).default(1),
  idempotencyKey: z.string().trim().min(8).max(128).optional(),
});

function hasLiveSupabase(): boolean {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? '';
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY ?? '';
  return Boolean(url && key && !url.includes('placeholder.supabase.co'));
}

/**
 * Public Business Booking API (`/api/public/book/[slug]`).
 * Shares the EXACT same PostgreSQL `booking_services`, `resources`, and atomic GiST
 * exclusion constraint (`23P01`) as WhatsApp chat and Flows — NEVER trusts client prices!
 */
export async function GET(
  _request: NextRequest,
  context: { params: Promise<{ slug: string }> }
) {
  const { slug } = await context.params;
  if (!hasLiveSupabase()) {
    return NextResponse.json({ found: false, services: [], resources: [], locations: [] });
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

  const [servicesRes, resourcesRes, locationsRes, settingsRes, waRes] = await Promise.all([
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
      .from('locations')
      .select('id, name, address, timezone')
      .eq('tenant_id', tenant.id)
      .eq('is_active', true),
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

  return NextResponse.json({
    found: true,
    business: {
      name: tenant.name,
      slug: tenant.slug,
      timezone: settingsRes.data?.timezone ?? 'Asia/Kolkata',
      bookingConfig,
      whatsappNumber,
      waBookingUrl: whatsappNumber
        ? buildWhatsAppShareUrl({ phone: whatsappNumber, message: 'BOOK' })
        : null,
    },
    services,
    resources: resourcesRes.data ?? [],
    locations: locationsRes.data ?? [],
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
  const parsed = PublicBookSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: 'Invalid booking request', issues: parsed.error.flatten().fieldErrors }, { status: 400 });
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
      .select('id, name, booking_kind, meeting_type, price_minor, currency, duration_minutes, payment_mode, deposit_value, hold_ttl_minutes, is_active')
      .eq('tenant_id', tenant.id)
      .eq('id', parsed.data.serviceId)
      .maybeSingle(),
    admin.from('tenant_settings').select('booking_config, business_phone_e164').eq('tenant_id', tenant.id).maybeSingle(),
    admin.from('wa_connections').select('display_phone_number').eq('tenant_id', tenant.id).eq('status', 'connected').limit(1).maybeSingle(),
  ]);

  if (!service || !service.is_active) {
    return NextResponse.json({ error: 'Selected service is unavailable.' }, { status: 404 });
  }

  // Guard against cross-tenant resource injection
  if (parsed.data.resourceId) {
    const { data: resRow } = await admin
      .from('resources')
      .select('id')
      .eq('id', parsed.data.resourceId)
      .eq('tenant_id', tenant.id)
      .eq('is_active', true)
      .maybeSingle();
    if (!resRow) return NextResponse.json({ error: 'Selected resource/seat is invalid.' }, { status: 400 });
  }

  const startMs = Date.parse(parsed.data.startsAtIso);
  if (!Number.isFinite(startMs) || startMs < Date.now() - 60_000) {
    return NextResponse.json({ error: 'Please select a future booking time slot.' }, { status: 400 });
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

  const { data: booking, error } = await admin
    .from('bookings')
    .insert({
      tenant_id: tenant.id,
      service_id: service.id,
      resource_id: parsed.data.resourceId ?? null,
      staff_id: parsed.data.staffId ?? null,
      customer_name: parsed.data.customerName,
      customer_phone_e164: phoneE164,
      starts_at: parsed.data.startsAtIso,
      ends_at: endsAtIso,
      tenant_timezone: 'Asia/Kolkata',
      status: payableMinor > 0 ? 'hold' : 'confirmed',
      quantity: parsed.data.quantity,
      price_minor: payableMinor,
      currency: service.currency,
      hold_expires_at: payableMinor > 0 ? holdExpiresAt : null,
      idempotency_key: parsed.data.idempotencyKey ?? `pub-${tenant.id}-${crypto.randomUUID()}`,
      public_token_hash: tokenHash,
    })
    .select('id, status, starts_at, ends_at, price_minor, currency, hold_expires_at')
    .single();

  if (error) {
    if (error.code === '23P01') {
      return NextResponse.json({ error: 'That seat/time slot was just reserved. Please pick another slot.' }, { status: 409 });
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
    timeZone: 'Asia/Kolkata',
  }) + ' IST';
  const confirmMsg = buildBookingConfirmationMessage({
    businessName: tenant.name,
    bookingRef: booking.id.slice(0, 8).toUpperCase(),
    customerName: parsed.data.customerName,
    serviceName: service.name,
    bookingKind: (service as { booking_kind?: string }).booking_kind ?? 'appointment',
    startsAtLabel,
    status: booking.status,
    amountLabel: payableMinor === 0 ? 'Free' : `${booking.currency} ${(payableMinor / 100).toFixed(2)}`,
    customNote: bookingConfig.confirmationMessage,
  });

  return NextResponse.json(
    {
      ok: true,
      data: {
        ...booking,
        service_name: service.name,
        booking_kind: (service as { booking_kind?: string }).booking_kind ?? 'appointment',
        meeting_type: (service as { meeting_type?: string }).meeting_type ?? 'in_person',
      },
      confirmationMessage: bookingConfig.confirmationMessage,
      whatsappShareUrl: buildWhatsAppShareUrl({ phone: waNum || null, message: confirmMsg }),
      publicToken: token,
    },
    { status: 201 }
  );
}
