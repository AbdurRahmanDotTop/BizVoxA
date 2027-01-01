import crypto from 'node:crypto';
import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { requirePlatformRole } from '@/lib/auth/platform';
import { toErrorResponse } from '@/lib/auth/account';
import { createServiceClient } from '@/lib/supabase/service';
import {
  FulfillmentStatusSchema,
  ItemTypeSchema,
  sanitizeSafeMediaOrLinkUrl,
} from '@/lib/commerce/store-config';
import { createTenantOrderWithCheckout, releaseOrderInventorySafe } from '@/lib/commerce/order-server';
import { normalizeToE164 } from '@/lib/crm/routing-and-export';

const CreateAdminSchema = z.object({
  entity: z.enum(['product', 'order', 'booking']),
  tenantId: z.string().uuid(),
  // Product fields
  name: z.string().trim().min(2).max(160).optional(),
  itemType: ItemTypeSchema.optional(),
  category: z.string().trim().max(100).optional(),
  priceMinor: z.number().int().min(0).optional(),
  currency: z.string().regex(/^[A-Z]{3}$/).default('INR'),
  sku: z.string().trim().max(80).optional(),
  stockQty: z.number().int().min(0).default(0),
  trackInventory: z.boolean().default(false),
  serviceDurationMinutes: z.number().int().min(5).max(1440).optional(),
  // Order fields
  customerName: z.string().trim().min(2).max(160).optional(),
  customerPhone: z.string().trim().max(24).optional(),
  customerEmail: z.string().trim().email().max(160).optional().or(z.literal('')),
  shippingAddress: z.string().trim().max(500).optional(),
  quantity: z.number().int().min(1).max(1000).default(1),
  // Booking fields
  serviceId: z.string().uuid().optional(),
  startsAtIso: z.string().datetime().optional(),
  notes: z.string().trim().max(500).optional(),
});

const PatchAdminSchema = z.object({
  entity: z.enum(['product', 'order', 'booking']),
  id: z.string().uuid(),
  tenantId: z.string().uuid(),
  isActive: z.boolean().optional(),
  name: z.string().trim().min(2).max(160).optional(),
  category: z.string().trim().max(100).optional(),
  fulfillmentStatus: FulfillmentStatusSchema.optional(),
  paymentStatus: z.enum(['unpaid', 'pending_verification', 'partial', 'paid', 'refunded', 'failed']).optional(),
  customerName: z.string().trim().min(2).max(160).optional(),
  customerPhone: z.string().trim().max(24).nullable().optional(),
  customerEmail: z.string().trim().email().max(160).nullable().optional().or(z.literal('')),
  bookingStatus: z.enum(['hold', 'pending_payment', 'confirmed', 'checked_in', 'completed', 'cancelled']).optional(),
  trackingCode: z.string().trim().max(120).nullable().optional(),
  trackingUrl: z.string().trim().max(500).nullable().optional(),
  notes: z.string().trim().max(500).nullable().optional(),
});

/**
 * Super Admin Cross-Tenant Commerce, Orders & Bookings Full CRUD API.
 * Strictly gated to `super_admin` platform role; all mutations audited.
 */
export async function GET(request: NextRequest) {
  try {
    await requirePlatformRole('super_admin');
    const tenantId = request.nextUrl.searchParams.get('tenantId') || '';
    const admin = createServiceClient();

    let prodQ = admin
      .from('products')
      .select('id, tenant_id, name, item_type, category, fulfillment_mode, is_active, is_featured, created_at, tenants(name, slug), product_variants(id, sku, price_minor, currency, track_inventory, stock_qty)')
      .order('created_at', { ascending: false })
      .limit(150);
    let ordQ = admin
      .from('orders')
      .select('id, tenant_id, order_number, channel, customer_name, customer_phone_e164, customer_email, status, payment_status, fulfillment_status, tracking_code, tracking_url, notes, total_minor, amount_paid_minor, currency, created_at, tenants(name, slug)')
      .order('created_at', { ascending: false })
      .limit(150);
    let bkQ = admin
      .from('bookings')
      .select('id, tenant_id, service_id, status, customer_name, customer_phone_e164, customer_email, notes, starts_at, ends_at, price_minor, currency, created_at, booking_services(name, booking_kind), tenants(name, slug)')
      .order('created_at', { ascending: false })
      .limit(150);
    let svcQ = admin
      .from('booking_services')
      .select('id, tenant_id, name, booking_kind, duration_minutes, price_minor, currency')
      .eq('is_active', true)
      .order('name');

    if (tenantId) {
      prodQ = prodQ.eq('tenant_id', tenantId);
      ordQ = ordQ.eq('tenant_id', tenantId);
      bkQ = bkQ.eq('tenant_id', tenantId);
      svcQ = svcQ.eq('tenant_id', tenantId);
    }

    const [{ data: tenants }, { data: products }, { data: orders }, { data: bookings }, { data: bookingServices }] = await Promise.all([
      admin.from('tenants').select('id, name, slug, status').order('name'),
      prodQ,
      ordQ,
      bkQ,
      svcQ,
    ]);

    return NextResponse.json({
      tenants: tenants ?? [],
      products: products ?? [],
      orders: orders ?? [],
      bookings: bookings ?? [],
      bookingServices: bookingServices ?? [],
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function POST(request: NextRequest) {
  try {
    const actor = await requirePlatformRole('super_admin');
    const parsed = CreateAdminSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid create payload' }, { status: 400 });
    }
    const d = parsed.data;
    const admin = createServiceClient();

    if (d.entity === 'product') {
      if (!d.name) return NextResponse.json({ error: 'Product/service name is required' }, { status: 400 });
      const iType = d.itemType ?? 'physical';
      const { data: prod, error: pErr } = await admin
        .from('products')
        .insert({
          tenant_id: d.tenantId,
          name: d.name,
          item_type: iType,
          category: d.category ?? '',
          fulfillment_mode: iType === 'physical' ? 'delivery' : 'digital',
          service_duration_minutes: iType === 'service' ? (d.serviceDurationMinutes ?? 30) : null,
          is_active: true,
        })
        .select('id, name')
        .single();
      if (pErr || !prod) return NextResponse.json({ error: 'Could not create item' }, { status: 500 });

      const cleanSku = (d.sku?.trim() || `${d.name.replace(/[^A-Z0-9]/gi, '').slice(0, 5)}-${crypto.randomBytes(2).toString('hex')}`).toUpperCase();
      await admin.from('product_variants').insert({
        tenant_id: d.tenantId,
        product_id: prod.id,
        sku: cleanSku,
        title: 'Default',
        price_minor: d.priceMinor ?? 0,
        currency: d.currency,
        track_inventory: iType === 'physical' ? d.trackInventory : false,
        stock_qty: iType === 'physical' ? d.stockQty : 0,
        is_active: true,
      });

      await admin.from('audit_logs').insert({
        tenant_id: d.tenantId,
        actor_user_id: actor.userId,
        action: 'admin.commerce_product_created',
        target_type: 'product',
        target_id: prod.id,
      });
      return NextResponse.json({ ok: true, id: prod.id }, { status: 201 });
    }

    if (d.entity === 'order') {
      if (!d.sku) return NextResponse.json({ error: 'SKU is required to create an order' }, { status: 400 });
      const res = await createTenantOrderWithCheckout({
        admin,
        tenantId: d.tenantId,
        channel: 'dashboard',
        customerName: d.customerName ?? 'Admin Order',
        customerPhoneE164: d.customerPhone ? normalizeToE164(d.customerPhone, 'IN') ?? d.customerPhone : null,
        customerEmail: d.customerEmail || null,
        shippingAddress: d.shippingAddress ?? null,
        items: [{ sku: d.sku, quantity: d.quantity }],
        initiatePayment: false,
        actorUserId: actor.userId,
      });
      if (!res.ok) return NextResponse.json({ error: res.error }, { status: res.httpStatus });
      return NextResponse.json({ ok: true, id: res.order.id }, { status: 201 });
    }

    // booking
    if (!d.serviceId || !d.startsAtIso || !d.customerName || !d.customerPhone) {
      return NextResponse.json({ error: 'serviceId, startsAtIso, customerName, and customerPhone are required' }, { status: 400 });
    }
    const { data: svc } = await admin
      .from('booking_services')
      .select('id, duration_minutes, price_minor, currency')
      .eq('id', d.serviceId)
      .eq('tenant_id', d.tenantId)
      .maybeSingle();
    if (!svc) return NextResponse.json({ error: 'Service not found for tenant' }, { status: 404 });

    const startMs = Date.parse(d.startsAtIso);
    const endsAtIso = new Date(startMs + svc.duration_minutes * 60_000).toISOString();
    const { data: bk, error: bkErr } = await admin
      .from('bookings')
      .insert({
        tenant_id: d.tenantId,
        service_id: svc.id,
        customer_name: d.customerName,
        customer_phone_e164: normalizeToE164(d.customerPhone, 'IN') ?? d.customerPhone,
        customer_email: d.customerEmail || null,
        notes: d.notes ?? null,
        starts_at: d.startsAtIso,
        ends_at: endsAtIso,
        tenant_timezone: 'Asia/Kolkata',
        status: 'confirmed',
        quantity: 1,
        price_minor: Number(svc.price_minor),
        currency: svc.currency,
        idempotency_key: `adm-bk-${crypto.randomUUID()}`,
      })
      .select('id')
      .single();
    if (bkErr || !bk) return NextResponse.json({ error: bkErr?.code === '23P01' ? 'Slot conflict' : 'Could not create booking' }, { status: bkErr?.code === '23P01' ? 409 : 500 });

    await admin.from('audit_logs').insert({
      tenant_id: d.tenantId,
      actor_user_id: actor.userId,
      action: 'admin.commerce_booking_created',
      target_type: 'booking',
      target_id: bk.id,
    });
    return NextResponse.json({ ok: true, id: bk.id }, { status: 201 });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function PATCH(request: NextRequest) {
  try {
    const actor = await requirePlatformRole('super_admin');
    const parsed = PatchAdminSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return NextResponse.json({ error: 'Invalid admin commerce update' }, { status: 400 });

    const d = parsed.data;
    const admin = createServiceClient();

    if (d.entity === 'product') {
      const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
      if (d.isActive !== undefined) patch.is_active = d.isActive;
      if (d.name !== undefined) patch.name = d.name;
      if (d.category !== undefined) patch.category = d.category;
      await admin.from('products').update(patch).eq('id', d.id).eq('tenant_id', d.tenantId);
    } else if (d.entity === 'order') {
      const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
      if (d.fulfillmentStatus) {
        patch.fulfillment_status = d.fulfillmentStatus;
        if (d.fulfillmentStatus === 'cancelled') {
          patch.status = 'cancelled';
          await releaseOrderInventorySafe(admin, d.tenantId, d.id);
        } else if (d.fulfillmentStatus === 'delivered' || d.fulfillmentStatus === 'completed') {
          patch.status = 'fulfilled';
        }
      }
      if (d.paymentStatus) {
        patch.payment_status = d.paymentStatus;
        if (d.paymentStatus === 'paid') patch.status = 'paid';
      }
      if (d.customerName !== undefined) patch.customer_name = d.customerName;
      if (d.customerPhone !== undefined) patch.customer_phone_e164 = d.customerPhone;
      if (d.customerEmail !== undefined) patch.customer_email = d.customerEmail || null;
      if (d.trackingCode !== undefined) patch.tracking_code = d.trackingCode;
      if (d.trackingUrl !== undefined) patch.tracking_url = sanitizeSafeMediaOrLinkUrl(d.trackingUrl, false);
      if (d.notes !== undefined) patch.notes = d.notes;
      await admin.from('orders').update(patch).eq('id', d.id).eq('tenant_id', d.tenantId);
    } else if (d.entity === 'booking') {
      const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
      if (d.bookingStatus) patch.status = d.bookingStatus;
      if (d.customerName !== undefined) patch.customer_name = d.customerName;
      if (d.customerPhone !== undefined) patch.customer_phone_e164 = d.customerPhone;
      if (d.customerEmail !== undefined) patch.customer_email = d.customerEmail || null;
      if (d.notes !== undefined) patch.notes = d.notes;
      await admin.from('bookings').update(patch).eq('id', d.id).eq('tenant_id', d.tenantId);
    }

    await admin.from('audit_logs').insert({
      tenant_id: d.tenantId,
      actor_user_id: actor.userId,
      action: `admin.commerce_${d.entity}_updated`,
      target_type: d.entity,
      target_id: d.id,
      metadata: d,
    });

    return NextResponse.json({ ok: true });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const actor = await requirePlatformRole('super_admin');
    const entity = request.nextUrl.searchParams.get('entity');
    const id = request.nextUrl.searchParams.get('id');
    const tenantId = request.nextUrl.searchParams.get('tenantId');
    if (!entity || !id || !tenantId || !['product', 'order', 'booking'].includes(entity)) {
      return NextResponse.json({ error: 'entity, id, and tenantId are required' }, { status: 400 });
    }

    const admin = createServiceClient();
    if (entity === 'product') {
      await admin.from('products').delete().eq('id', id).eq('tenant_id', tenantId);
    } else if (entity === 'order') {
      await releaseOrderInventorySafe(admin, tenantId, id);
      await admin.from('orders').delete().eq('id', id).eq('tenant_id', tenantId);
    } else if (entity === 'booking') {
      await admin.from('bookings').delete().eq('id', id).eq('tenant_id', tenantId);
    }

    await admin.from('audit_logs').insert({
      tenant_id: tenantId,
      actor_user_id: actor.userId,
      action: `admin.commerce_${entity}_deleted`,
      target_type: entity,
      target_id: id,
    });

    return NextResponse.json({ ok: true });
  } catch (err) {
    return toErrorResponse(err);
  }
}
