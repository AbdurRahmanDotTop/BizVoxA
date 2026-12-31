import crypto from 'node:crypto';
import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { createServiceClient } from '@/lib/supabase/service';
import { normalizeToE164 } from '@/lib/crm/routing-and-export';
import { computeBookingPayableMinor, generatePublicBookingToken } from '@/lib/booking/engine';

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

  const [servicesRes, resourcesRes, locationsRes] = await Promise.all([
    admin
      .from('booking_services')
      .select('id, name, description, price_minor, currency, duration_minutes, payment_mode, deposit_value, meeting_type')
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
  ]);

  return NextResponse.json({
    found: true,
    business: { name: tenant.name, slug: tenant.slug },
    services: servicesRes.data ?? [],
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
    .select('id, slug, status')
    .eq('slug', slug)
    .in('status', ['active', 'trialing'])
    .maybeSingle();

  if (!tenant) {
    return NextResponse.json({ error: 'Business booking page not found.' }, { status: 404 });
  }

  const { data: service } = await admin
    .from('booking_services')
    .select('id, price_minor, currency, duration_minutes, payment_mode, deposit_value, hold_ttl_minutes, is_active')
    .eq('tenant_id', tenant.id)
    .eq('id', parsed.data.serviceId)
    .maybeSingle();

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

  return NextResponse.json({ ok: true, data: booking, publicToken: token }, { status: 201 });
}
