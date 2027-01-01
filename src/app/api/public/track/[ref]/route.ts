import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { createServiceClient } from '@/lib/supabase/service';
import { checkRateLimit, getClientIp, rateLimitResponse } from '@/lib/rate-limit';
import { isWithinPolicyWindow, parseCommerceConfig } from '@/lib/commerce/store-config';
import { listSafeTenantPaymentOptions, createTenantCheckoutForPurpose } from '@/lib/commerce/order-server';
import { syncBookingToGoogleCalendar } from '@/lib/booking/google-calendar';
import { buildSiteUrl } from '@/lib/config/site-url';

const ActionSchema = z.object({
  action: z.enum(['cancel_booking', 'pay_now']),
  phoneLast4: z.string().regex(/^\d{4}$/, 'Enter the last 4 digits of your registered phone number.'),
  connectionId: z.string().uuid().optional(),
});

function matchesLast4(phone: string | null | undefined, last4: string | null): boolean {
  if (!last4 || !/^\d{4}$/.test(last4)) return false;
  const digits = String(phone ?? '').replace(/\D/g, '');
  return digits.length >= 4 && digits.endsWith(last4);
}

/**
 * Unified Public Order & Booking Tracker (`GET/POST /api/public/track/[ref]`).
 * - Without `?last4=`: returns non-PII existence + status summary only.
 * - With matching `?last4=<4 digits>`: returns full tracking timeline, items/service,
 *   payment balance, receipt URL, active payment options, and policy-checked cancel action.
 */
export async function GET(
  request: NextRequest,
  context: { params: Promise<{ ref: string }> }
) {
  const ip = getClientIp(request);
  const rl = checkRateLimit(`pub-track:${ip}`, { limit: 30, windowMs: 60_000 });
  if (!rl.success) return rateLimitResponse(rl);

  const { ref } = await context.params;
  const cleanRef = ref.trim().toUpperCase();
  const last4 = (request.nextUrl.searchParams.get('last4') ?? '').trim();
  const admin = createServiceClient();

  if (cleanRef.startsWith('ORD-')) {
    const { data: ord } = await admin
      .from('orders')
      .select('id, tenant_id, order_number, status, payment_status, fulfillment_status, tracking_code, tracking_url, payment_intent_id, total_minor, subtotal_minor, tax_minor, shipping_minor, amount_payable_now_minor, amount_paid_minor, currency, customer_name, customer_phone_e164, shipping_address, created_at, updated_at, order_items(name_snapshot, sku_snapshot, quantity, line_total_minor), tenants(name, slug)')
      .eq('order_number', cleanRef)
      .maybeSingle();

    if (!ord) return NextResponse.json({ found: false, error: 'Order reference not found.' }, { status: 404 });
    const verified = matchesLast4(ord.customer_phone_e164, last4);
    const tenant = (ord as { tenants?: { name?: string; slug?: string } }).tenants;

    if (!verified) {
      return NextResponse.json({
        found: true,
        kind: 'order',
        ref: ord.order_number,
        businessName: tenant?.name ?? 'Business',
        status: ord.fulfillment_status,
        paymentStatus: ord.payment_status,
        requiresVerification: true,
      });
    }

    const [{ data: events }, payOpts] = await Promise.all([
      admin
        .from('order_events')
        .select('id, event_type, to_status, note, created_at')
        .eq('order_id', ord.id)
        .eq('tenant_id', ord.tenant_id)
        .order('created_at', { ascending: false })
        .limit(20),
      listSafeTenantPaymentOptions(admin, ord.tenant_id),
    ]);

    const balanceMinor = Math.max(0, Number(ord.total_minor) - Number(ord.amount_paid_minor ?? 0));
    return NextResponse.json({
      found: true,
      kind: 'order',
      ref: ord.order_number,
      businessName: tenant?.name ?? 'Business',
      shopUrl: tenant?.slug ? buildSiteUrl(`/shop/${tenant.slug}`, request.headers.get('origin') ?? undefined) : null,
      requiresVerification: false,
      order: {
        id: ord.id,
        orderNumber: ord.order_number,
        status: ord.status,
        paymentStatus: ord.payment_status,
        fulfillmentStatus: ord.fulfillment_status,
        trackingCode: ord.tracking_code,
        trackingUrl: ord.tracking_url,
        subtotalMinor: Number(ord.subtotal_minor),
        taxMinor: Number(ord.tax_minor),
        shippingMinor: Number(ord.shipping_minor),
        totalMinor: Number(ord.total_minor),
        amountPaidMinor: Number(ord.amount_paid_minor ?? 0),
        balanceMinor,
        currency: ord.currency,
        customerName: ord.customer_name,
        shippingAddress: ord.shipping_address,
        createdAt: ord.created_at,
        items: ord.order_items ?? [],
        receiptPath:
          ord.payment_status === 'paid' && ord.payment_intent_id
            ? `/api/payments/receipt/${ord.payment_intent_id}`
            : null,
        events: events ?? [],
      },
      paymentOptions: balanceMinor > 0 ? payOpts : [],
    });
  }

  // Otherwise match booking short Ref (first 8 uppercase chars of UUID)
  if (!/^[A-F0-9]{8}$/.test(cleanRef)) {
    return NextResponse.json({ found: false, error: 'Invalid tracking reference.' }, { status: 400 });
  }
  const { data: recentBks } = await admin
    .from('bookings')
    .select('id, tenant_id, status, starts_at, ends_at, tenant_timezone, price_minor, currency, customer_name, customer_phone_e164, created_at, booking_services(name, booking_kind, meeting_type), resources(name), staff_members(display_name), tenants(name, slug)')
    .order('created_at', { ascending: false })
    .limit(500);

  const bk = (recentBks ?? []).find((b) => b.id.slice(0, 8).toUpperCase() === cleanRef);
  if (!bk) return NextResponse.json({ found: false, error: 'Booking reference not found.' }, { status: 404 });

  const tenant = (bk as { tenants?: { name?: string; slug?: string } }).tenants;
  if (!matchesLast4(bk.customer_phone_e164, last4)) {
    return NextResponse.json({
      found: true,
      kind: 'booking',
      ref: cleanRef,
      businessName: tenant?.name ?? 'Business',
      status: bk.status,
      requiresVerification: true,
    });
  }

  const [{ data: settings }, { data: bp }, payOpts] = await Promise.all([
    admin.from('tenant_settings').select('commerce_config').eq('tenant_id', bk.tenant_id).maybeSingle(),
    admin.from('booking_payments').select('intent_id').eq('booking_id', bk.id).limit(1).maybeSingle(),
    listSafeTenantPaymentOptions(admin, bk.tenant_id),
  ]);
  const policyCfg = parseCommerceConfig(settings?.commerce_config);
  const cancelPolicy = isWithinPolicyWindow({
    targetIso: bk.starts_at,
    windowHours: policyCfg.cancelWindowHours,
    allow: policyCfg.allowCustomerCancel && ['hold', 'pending_payment', 'confirmed'].includes(bk.status),
  });
  const svc = (bk as { booking_services?: { name?: string; booking_kind?: string; meeting_type?: string } }).booking_services;
  const seat = (bk as { resources?: { name?: string } }).resources;
  const staff = (bk as { staff_members?: { display_name?: string } }).staff_members;

  return NextResponse.json({
    found: true,
    kind: 'booking',
    ref: cleanRef,
    businessName: tenant?.name ?? 'Business',
    bookingUrl: tenant?.slug ? buildSiteUrl(`/book/${tenant.slug}`, request.headers.get('origin') ?? undefined) : null,
    requiresVerification: false,
    booking: {
      id: bk.id,
      status: bk.status,
      serviceName: svc?.name ?? 'Booking',
      bookingKind: svc?.booking_kind ?? 'appointment',
      meetingType: svc?.meeting_type ?? 'in_person',
      resourceName: seat?.name ?? null,
      staffName: staff?.display_name ?? null,
      startsAt: bk.starts_at,
      endsAt: bk.ends_at,
      timeZone: bk.tenant_timezone ?? 'Asia/Kolkata',
      priceMinor: Number(bk.price_minor),
      currency: bk.currency,
      customerName: bk.customer_name,
      receiptPath: bp?.intent_id ? `/api/payments/receipt/${bp.intent_id}` : null,
      canCancel: cancelPolicy.allowed,
      cancelReason: cancelPolicy.reason ?? null,
      needsPayment: ['hold', 'pending_payment'].includes(bk.status) && Number(bk.price_minor) > 0,
    },
    paymentOptions: ['hold', 'pending_payment'].includes(bk.status) && Number(bk.price_minor) > 0 ? payOpts : [],
  });
}

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ ref: string }> }
) {
  const ip = getClientIp(request);
  const rl = checkRateLimit(`pub-track-act:${ip}`, { limit: 15, windowMs: 60_000 });
  if (!rl.success) return rateLimitResponse(rl);

  const { ref } = await context.params;
  const cleanRef = ref.trim().toUpperCase();
  const parsed = ActionSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid action' }, { status: 400 });
  }
  const admin = createServiceClient();

  if (parsed.data.action === 'pay_now') {
    if (cleanRef.startsWith('ORD-')) {
      const { data: ord } = await admin
        .from('orders')
        .select('id, tenant_id, order_number, total_minor, amount_paid_minor, currency, customer_name, customer_phone_e164, customer_email')
        .eq('order_number', cleanRef)
        .maybeSingle();
      if (!ord || !matchesLast4(ord.customer_phone_e164, parsed.data.phoneLast4)) {
        return NextResponse.json({ error: 'Verification failed for this order.' }, { status: 403 });
      }
      const bal = Math.max(0, Number(ord.total_minor) - Number(ord.amount_paid_minor ?? 0));
      if (bal <= 0) return NextResponse.json({ error: 'Order is already paid.' }, { status: 409 });
      const res = await createTenantCheckoutForPurpose({
        admin,
        tenantId: ord.tenant_id,
        purposeType: 'order',
        purposeId: ord.id,
        amountMinor: bal,
        currency: ord.currency,
        connectionId: parsed.data.connectionId ?? null,
        customerName: ord.customer_name || `Order ${cleanRef}`,
        customerEmail: ord.customer_email,
        customerPhone: ord.customer_phone_e164,
        description: `Order ${cleanRef}`,
        requestOrigin: request.headers.get('origin'),
      });
      if ('error' in res) return NextResponse.json({ error: res.error, code: res.code }, { status: res.httpStatus });
      return NextResponse.json({ ok: true, checkout: res });
    }
    const { data: bks } = await admin
      .from('bookings')
      .select('id, tenant_id, status, price_minor, currency, customer_name, customer_phone_e164, customer_email, booking_services(name)')
      .order('created_at', { ascending: false })
      .limit(500);
    const bk = (bks ?? []).find((b) => b.id.slice(0, 8).toUpperCase() === cleanRef);
    if (!bk || !matchesLast4(bk.customer_phone_e164, parsed.data.phoneLast4)) {
      return NextResponse.json({ error: 'Verification failed for this booking.' }, { status: 403 });
    }
    const res = await createTenantCheckoutForPurpose({
      admin,
      tenantId: bk.tenant_id,
      purposeType: 'booking',
      purposeId: bk.id,
      amountMinor: Number(bk.price_minor),
      currency: bk.currency,
      connectionId: parsed.data.connectionId ?? null,
      customerName: bk.customer_name,
      customerEmail: bk.customer_email,
      customerPhone: bk.customer_phone_e164,
      description: `${(bk as { booking_services?: { name?: string } }).booking_services?.name ?? 'Booking'} (${cleanRef})`,
      requestOrigin: request.headers.get('origin'),
    });
    if ('error' in res) return NextResponse.json({ error: res.error, code: res.code }, { status: res.httpStatus });
    return NextResponse.json({ ok: true, checkout: res });
  }

  // Cancel booking (policy-guarded!)
  const { data: bks } = await admin
    .from('bookings')
    .select('id, tenant_id, status, starts_at, ends_at, customer_phone_e164')
    .order('created_at', { ascending: false })
    .limit(500);
  const bk = (bks ?? []).find((b) => b.id.slice(0, 8).toUpperCase() === cleanRef);
  if (!bk || !matchesLast4(bk.customer_phone_e164, parsed.data.phoneLast4)) {
    return NextResponse.json({ error: 'Verification failed for this booking.' }, { status: 403 });
  }
  const { data: settings } = await admin.from('tenant_settings').select('commerce_config').eq('tenant_id', bk.tenant_id).maybeSingle();
  const cfg = parseCommerceConfig(settings?.commerce_config);
  const win = isWithinPolicyWindow({
    targetIso: bk.starts_at,
    windowHours: cfg.cancelWindowHours,
    allow: cfg.allowCustomerCancel && ['hold', 'pending_payment', 'confirmed'].includes(bk.status),
  });
  if (!win.allowed) {
    return NextResponse.json({ error: win.reason ?? 'Cancellation not permitted.' }, { status: 409 });
  }
  await admin.from('bookings').update({ status: 'cancelled', hold_expires_at: null, updated_at: new Date().toISOString() }).eq('id', bk.id).eq('tenant_id', bk.tenant_id);
  await admin.from('booking_events').insert({ booking_id: bk.id, tenant_id: bk.tenant_id, event_type: 'status_changed', from_status: bk.status, to_status: 'cancelled', metadata: { source: 'public_track' } });
  void syncBookingToGoogleCalendar({ tenantId: bk.tenant_id, bookingId: bk.id, action: 'delete', summary: 'Cancelled', description: '', startsAtIso: bk.starts_at, endsAtIso: bk.ends_at, timeZone: 'Asia/Kolkata' });
  return NextResponse.json({ ok: true, status: 'cancelled' });
}
