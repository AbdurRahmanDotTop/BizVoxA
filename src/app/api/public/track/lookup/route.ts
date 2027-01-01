import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { createServiceClient } from '@/lib/supabase/service';
import { normalizeToE164 } from '@/lib/crm/routing-and-export';
import { checkRateLimit, getClientIp, rateLimitResponse } from '@/lib/rate-limit';
import { buildSiteUrl } from '@/lib/config/site-url';

const LookupSchema = z.object({
  slug: z.string().trim().min(1).max(120),
  phone: z.string().trim().min(7, 'Please enter a valid contact number.').max(24),
  /** Verification factor: registered email address OR an exact order/booking reference belonging to this phone. */
  verification: z.string().trim().min(3, 'Enter your registered email address or an order/booking reference to verify.').max(180),
});

/**
 * Privacy-Safe Customer Order & Booking Lookup by Contact Number.
 * POST /api/public/track/lookup
 * - Strictly tenant-scoped to `slug`.
 * - Rate-limited per IP+slug (20/min).
 * - Requires BOTH matching phone number AND verification (registered email OR exact order/booking ref)
 *   before returning the customer's orders/bookings — preventing phone enumeration leaks.
 */
export async function POST(request: NextRequest) {
  const parsed = LookupSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? 'Invalid lookup request' },
      { status: 400 }
    );
  }

  const ip = getClientIp(request);
  const rl = checkRateLimit(`pub-track-lookup:${parsed.data.slug}:${ip}`, { limit: 20, windowMs: 60_000 });
  if (!rl.success) return rateLimitResponse(rl);

  const phoneE164 = normalizeToE164(parsed.data.phone, 'IN');
  const digits = phoneE164 ? phoneE164.replace(/\D/g, '') : '';
  if (!phoneE164 || digits.length < 10) {
    return NextResponse.json({ error: 'Please enter a valid phone number (at least 10 digits).' }, { status: 400 });
  }

  const admin = createServiceClient();
  const { data: tenant } = await admin
    .from('tenants')
    .select('id, name, slug, legacy_account_id')
    .eq('slug', parsed.data.slug)
    .in('status', ['active', 'trialing'])
    .maybeSingle();

  if (!tenant) {
    return NextResponse.json({ error: 'Business store not found.' }, { status: 404 });
  }

  const verifyRaw = parsed.data.verification.trim();
  const verifyEmail = verifyRaw.includes('@') ? verifyRaw.toLowerCase() : null;
  const verifyRef = !verifyEmail ? verifyRaw.toUpperCase() : null;

  const [{ data: orders }, { data: bookings }, contactRes] = await Promise.all([
    admin
      .from('orders')
      .select('id, order_number, status, payment_status, fulfillment_status, total_minor, amount_paid_minor, currency, customer_email, created_at, order_items(name_snapshot, quantity)')
      .eq('tenant_id', tenant.id)
      .eq('customer_phone_e164', phoneE164)
      .order('created_at', { ascending: false })
      .limit(20),
    admin
      .from('bookings')
      .select('id, status, starts_at, ends_at, price_minor, currency, customer_email, created_at, booking_services(name, booking_kind)')
      .eq('tenant_id', tenant.id)
      .eq('customer_phone_e164', phoneE164)
      .order('starts_at', { ascending: false })
      .limit(20),
    tenant.legacy_account_id
      ? admin
          .from('contacts')
          .select('email')
          .eq('account_id', tenant.legacy_account_id)
          .eq('phone_normalized', digits)
          .maybeSingle()
      : Promise.resolve({ data: null }),
  ]);

  const orderRows = orders ?? [];
  const bookingRows = bookings ?? [];

  if (orderRows.length === 0 && bookingRows.length === 0) {
    return NextResponse.json(
      { error: 'No orders or bookings found for this contact number.' },
      { status: 404 }
    );
  }

  const knownEmails = new Set<string>();
  if (contactRes.data?.email) knownEmails.add(contactRes.data.email.trim().toLowerCase());
  for (const o of orderRows) if (o.customer_email) knownEmails.add(o.customer_email.trim().toLowerCase());
  for (const b of bookingRows) if (b.customer_email) knownEmails.add(b.customer_email.trim().toLowerCase());

  const emailMatched = Boolean(verifyEmail && knownEmails.has(verifyEmail));
  const refMatched = Boolean(
    verifyRef &&
      (orderRows.some((o) => (o.order_number ?? '').toUpperCase() === verifyRef) ||
        bookingRows.some((b) => b.id.slice(0, 8).toUpperCase() === verifyRef))
  );

  if (!emailMatched && !refMatched) {
    return NextResponse.json(
      {
        error: 'Verification did not match. Enter the email address used on your order/booking or your exact reference ID (e.g. ORD-2027-XXXXXX).',
      },
      { status: 403 }
    );
  }

  const origin = request.headers.get('origin') ?? undefined;
  return NextResponse.json({
    ok: true,
    businessName: tenant.name,
    orders: orderRows.map((o) => {
      const ref = o.order_number || o.id.slice(0, 8).toUpperCase();
      return {
        id: o.id,
        ref,
        status: o.fulfillment_status,
        paymentStatus: o.payment_status,
        totalMinor: Number(o.total_minor),
        amountPaidMinor: Number(o.amount_paid_minor ?? 0),
        currency: o.currency,
        createdAt: o.created_at,
        items: (o.order_items ?? []) as Array<{ name_snapshot: string; quantity: number }>,
        trackUrl: buildSiteUrl(`/track/${ref}`, origin),
      };
    }),
    bookings: bookingRows.map((b) => {
      const ref = b.id.slice(0, 8).toUpperCase();
      const svc = (b as { booking_services?: { name?: string; booking_kind?: string } }).booking_services;
      return {
        id: b.id,
        ref,
        status: b.status,
        serviceName: svc?.name ?? 'Booking',
        bookingKind: svc?.booking_kind ?? 'appointment',
        startsAt: b.starts_at,
        priceMinor: Number(b.price_minor),
        currency: b.currency,
        trackUrl: buildSiteUrl(`/track/${ref}`, origin),
      };
    }),
  });
}
