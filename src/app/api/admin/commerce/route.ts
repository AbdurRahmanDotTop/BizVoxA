import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { requirePlatformRole } from '@/lib/auth/platform';
import { toErrorResponse } from '@/lib/auth/account';
import { createServiceClient } from '@/lib/supabase/service';
import { FulfillmentStatusSchema, sanitizeSafeMediaOrLinkUrl } from '@/lib/commerce/store-config';
import { releaseOrderInventorySafe } from '@/lib/commerce/order-server';

const PatchAdminSchema = z.object({
  entity: z.enum(['product', 'order', 'booking']),
  id: z.string().uuid(),
  tenantId: z.string().uuid(),
  isActive: z.boolean().optional(),
  fulfillmentStatus: FulfillmentStatusSchema.optional(),
  bookingStatus: z.enum(['hold', 'pending_payment', 'confirmed', 'checked_in', 'completed', 'cancelled']).optional(),
  trackingCode: z.string().trim().max(120).nullable().optional(),
  trackingUrl: z.string().trim().max(500).nullable().optional(),
  name: z.string().trim().min(2).max(160).optional(),
});

/**
 * Super Admin Cross-Tenant Commerce & Bookings Control API.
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
      .select('id, tenant_id, order_number, channel, customer_name, customer_phone_e164, status, payment_status, fulfillment_status, tracking_code, total_minor, amount_paid_minor, currency, created_at, tenants(name, slug)')
      .order('created_at', { ascending: false })
      .limit(150);
    let bkQ = admin
      .from('bookings')
      .select('id, tenant_id, status, customer_name, customer_phone_e164, starts_at, ends_at, price_minor, currency, created_at, booking_services(name, booking_kind), tenants(name, slug)')
      .order('created_at', { ascending: false })
      .limit(150);

    if (tenantId) {
      prodQ = prodQ.eq('tenant_id', tenantId);
      ordQ = ordQ.eq('tenant_id', tenantId);
      bkQ = bkQ.eq('tenant_id', tenantId);
    }

    const [{ data: tenants }, { data: products }, { data: orders }, { data: bookings }] = await Promise.all([
      admin.from('tenants').select('id, name, slug, status').order('name'),
      prodQ,
      ordQ,
      bkQ,
    ]);

    return NextResponse.json({
      tenants: tenants ?? [],
      products: products ?? [],
      orders: orders ?? [],
      bookings: bookings ?? [],
    });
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
      if (d.trackingCode !== undefined) patch.tracking_code = d.trackingCode;
      if (d.trackingUrl !== undefined) patch.tracking_url = sanitizeSafeMediaOrLinkUrl(d.trackingUrl, false);
      await admin.from('orders').update(patch).eq('id', d.id).eq('tenant_id', d.tenantId);
    } else if (d.entity === 'booking' && d.bookingStatus) {
      await admin
        .from('bookings')
        .update({ status: d.bookingStatus, updated_at: new Date().toISOString() })
        .eq('id', d.id)
        .eq('tenant_id', d.tenantId);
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
