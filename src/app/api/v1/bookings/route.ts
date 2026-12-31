import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { requirePermission } from '@/lib/tenancy/context';
import { requireFeature } from '@/lib/billing/feature-access';
import { toErrorResponse } from '@/lib/auth/account';
import { createClient } from '@/lib/supabase/server';
import { createServiceClient } from '@/lib/supabase/service';
import { normalizeToE164 } from '@/lib/crm/routing-and-export';
import {
  computeBookingPayableMinor,
  generatePublicBookingToken,
} from '@/lib/booking/engine';

const CreateBookingHoldSchema = z.object({
  serviceId: z.string().uuid(),
  resourceId: z.string().uuid().optional(),
  staffId: z.string().uuid().optional(),
  customerName: z.string().trim().min(2).max(160),
  customerPhone: z.string().trim().min(7).max(24),
  startsAtIso: z.string().datetime(),
  quantity: z.number().int().min(1).max(100).default(1),
  idempotencyKey: z.string().trim().min(8).max(128),
  tenantTimezone: z.string().trim().min(3).max(64).default('Asia/Kolkata'),
});

export async function GET() {
  try {
    const ctx = await requirePermission('bookings:read');
    await requireFeature('whatsapp_booking', ctx.tenantId);
    const supabase = await createClient();
    const [bookingsRes, servicesRes] = await Promise.all([
      supabase
        .from('bookings')
        .select('id, service_id, resource_id, staff_id, customer_name, customer_phone_e164, starts_at, ends_at, tenant_timezone, status, quantity, price_minor, currency, hold_expires_at, created_at')
        .eq('tenant_id', ctx.tenantId)
        .order('starts_at', { ascending: true })
        .limit(200),
      supabase
        .from('booking_services')
        .select('id, name, booking_kind, meeting_type')
        .eq('tenant_id', ctx.tenantId),
    ]);
    if (bookingsRes.error) return NextResponse.json({ error: 'Could not load bookings' }, { status: 500 });
    const svcMap = new Map((servicesRes.data ?? []).map((s) => [s.id, s]));
    const enriched = (bookingsRes.data ?? []).map((b) => {
      const svc = svcMap.get(b.service_id);
      return {
        ...b,
        service_name: svc?.name ?? 'Booking',
        booking_kind: svc?.booking_kind ?? 'appointment',
        meeting_type: svc?.meeting_type ?? 'in_person',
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

    const supabase = await createClient();
    // Re-read authoritative service pricing/duration from DB — NEVER trust client prices!
    const { data: service, error: svcErr } = await supabase
      .from('booking_services')
      .select('id, price_minor, currency, duration_minutes, payment_mode, deposit_value, hold_ttl_minutes, is_active')
      .eq('tenant_id', ctx.tenantId)
      .eq('id', parsed.data.serviceId)
      .maybeSingle();

    if (svcErr || !service || !service.is_active) {
      return NextResponse.json({ error: 'Service not found or inactive' }, { status: 404 });
    }

    const startMs = Date.parse(parsed.data.startsAtIso);
    const endsAtIso = new Date(startMs + service.duration_minutes * 60_000).toISOString();
    const holdExpiresAt = new Date(Date.now() + service.hold_ttl_minutes * 60_000).toISOString();
    const payableMinor = computeBookingPayableMinor({
      serviceUnitPriceMinor: service.price_minor,
      quantity: parsed.data.quantity,
      paymentMode: service.payment_mode,
      depositValue: service.deposit_value,
    });
    const { token, tokenHash } = generatePublicBookingToken();

    const admin = createServiceClient();
    const { data, error } = await admin
      .from('bookings')
      .insert({
        tenant_id: ctx.tenantId,
        service_id: service.id,
        resource_id: parsed.data.resourceId ?? null,
        staff_id: parsed.data.staffId ?? null,
        customer_name: parsed.data.customerName,
        customer_phone_e164: phoneE164,
        starts_at: parsed.data.startsAtIso,
        ends_at: endsAtIso,
        tenant_timezone: parsed.data.tenantTimezone,
        status: payableMinor > 0 ? 'hold' : 'confirmed',
        quantity: parsed.data.quantity,
        price_minor: payableMinor,
        currency: service.currency,
        hold_expires_at: payableMinor > 0 ? holdExpiresAt : null,
        idempotency_key: parsed.data.idempotencyKey,
        public_token_hash: tokenHash,
      })
      .select('id, status, starts_at, ends_at, price_minor, currency, hold_expires_at')
      .single();

    if (error) {
      // PostgreSQL GiST exclusion violation (`23P01`) -> atomic double-booking prevented!
      if (error.code === '23P01') {
        return NextResponse.json(
          { error: 'That seat/time slot was just reserved. Please pick another slot.' },
          { status: 409 }
        );
      }
      if (error.code === '23505') {
        return NextResponse.json({ error: 'Duplicate idempotency_key' }, { status: 409 });
      }
      return NextResponse.json({ error: 'Could not create booking hold' }, { status: 500 });
    }

    return NextResponse.json({ data, publicToken: token }, { status: 201 });
  } catch (err) {
    return toErrorResponse(err);
  }
}
