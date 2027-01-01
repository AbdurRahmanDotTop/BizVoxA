import crypto from 'node:crypto';
import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { requirePermission } from '@/lib/tenancy/context';
import { requireFeature } from '@/lib/billing/feature-access';
import { toErrorResponse } from '@/lib/auth/account';
import { createServiceClient } from '@/lib/supabase/service';
import {
  CommercePaymentModeSchema,
  FulfillmentModeSchema,
  ItemTypeSchema,
  sanitizeSafeMediaOrLinkUrl,
} from '@/lib/commerce/store-config';

const PatchVariantSchema = z.object({
  id: z.string().uuid().optional(),
  sku: z.string().trim().min(1).max(80),
  title: z.string().trim().min(1).max(120).default('Default'),
  priceMinor: z.number().int().min(0).max(1_000_000_000),
  compareAtPriceMinor: z.number().int().min(0).max(1_000_000_000).nullable().optional(),
  currency: z.string().regex(/^[A-Z]{3}$/).default('INR'),
  trackInventory: z.boolean().default(false),
  stockQty: z.number().int().min(0).max(1_000_000).default(0),
  isActive: z.boolean().default(true),
  imageUrl: z.string().trim().max(1000).nullable().optional(),
});

const PatchProductSchema = z.object({
  name: z.string().trim().min(2).max(160).optional(),
  description: z.string().trim().max(3000).optional(),
  itemType: ItemTypeSchema.optional(),
  category: z.string().trim().max(100).optional(),
  fulfillmentMode: FulfillmentModeSchema.optional(),
  imageUrl: z.string().trim().max(1000).nullable().optional(),
  galleryUrls: z.array(z.string().trim().max(1000)).max(8).optional(),
  serviceDurationMinutes: z.number().int().min(5).max(1440).nullable().optional(),
  bookingServiceId: z.string().uuid().nullable().optional(),
  paymentMode: CommercePaymentModeSchema.optional(),
  depositValue: z.number().int().min(0).max(1_000_000_000).optional(),
  isFeatured: z.boolean().optional(),
  isActive: z.boolean().optional(),
  sortOrder: z.number().int().min(0).max(10000).optional(),
  variants: z.array(PatchVariantSchema).max(30).optional(),
});

export async function GET(
  _request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const ctx = await requirePermission('commerce:read');
    await requireFeature('commerce_catalog', ctx.tenantId);
    const { id } = await context.params;
    const admin = createServiceClient();
    const { data, error } = await admin
      .from('products')
      .select(
        'id, name, description, item_type, category, fulfillment_mode, image_url, gallery_urls, service_duration_minutes, booking_service_id, payment_mode, deposit_value, is_featured, is_active, sort_order, created_at, updated_at, product_variants(id, sku, title, price_minor, compare_at_price_minor, currency, track_inventory, stock_qty, is_active, image_url)'
      )
      .eq('id', id)
      .eq('tenant_id', ctx.tenantId)
      .maybeSingle();
    if (error || !data) return NextResponse.json({ error: 'Product not found' }, { status: 404 });
    return NextResponse.json({ data });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const ctx = await requirePermission('commerce:write');
    await requireFeature('commerce_catalog', ctx.tenantId);
    const { id } = await context.params;
    const parsed = PatchProductSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? 'Invalid update payload' },
        { status: 400 }
      );
    }

    const admin = createServiceClient();
    const { data: existing } = await admin
      .from('products')
      .select('id, item_type')
      .eq('id', id)
      .eq('tenant_id', ctx.tenantId)
      .maybeSingle();
    if (!existing) return NextResponse.json({ error: 'Product not found' }, { status: 404 });

    const d = parsed.data;
    if (d.bookingServiceId) {
      const { data: bs } = await admin
        .from('booking_services')
        .select('id')
        .eq('id', d.bookingServiceId)
        .eq('tenant_id', ctx.tenantId)
        .maybeSingle();
      if (!bs) return NextResponse.json({ error: 'Linked booking service not found' }, { status: 404 });
    }

    const nextType = d.itemType ?? (existing.item_type as 'physical' | 'digital' | 'service');
    const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
    if (d.name !== undefined) patch.name = d.name;
    if (d.description !== undefined) patch.description = d.description;
    if (d.itemType !== undefined) patch.item_type = d.itemType;
    if (d.category !== undefined) patch.category = d.category;
    if (d.fulfillmentMode !== undefined) {
      patch.fulfillment_mode = nextType === 'digital' || nextType === 'service' ? 'digital' : d.fulfillmentMode;
    }
    if (d.imageUrl !== undefined) patch.image_url = sanitizeSafeMediaOrLinkUrl(d.imageUrl, false);
    if (d.galleryUrls !== undefined) {
      patch.gallery_urls = d.galleryUrls
        .map((u) => sanitizeSafeMediaOrLinkUrl(u, false))
        .filter((u): u is string => Boolean(u));
    }
    if (d.serviceDurationMinutes !== undefined) {
      patch.service_duration_minutes = nextType === 'service' ? d.serviceDurationMinutes : null;
    }
    if (d.bookingServiceId !== undefined) patch.booking_service_id = d.bookingServiceId;
    if (d.paymentMode !== undefined) patch.payment_mode = d.paymentMode;
    if (d.depositValue !== undefined) patch.deposit_value = d.depositValue;
    if (d.isFeatured !== undefined) patch.is_featured = d.isFeatured;
    if (d.isActive !== undefined) patch.is_active = d.isActive;
    if (d.sortOrder !== undefined) patch.sort_order = d.sortOrder;

    const { error: upErr } = await admin
      .from('products')
      .update(patch)
      .eq('id', id)
      .eq('tenant_id', ctx.tenantId);
    if (upErr) return NextResponse.json({ error: 'Could not update product' }, { status: 500 });

    if (d.variants) {
      const keptIds: string[] = [];
      for (const v of d.variants) {
        const cleanSku = (v.sku.trim() || `ITEM-${crypto.randomBytes(2).toString('hex')}`).toUpperCase();
        if (v.id) {
          const { error: vUpErr } = await admin
            .from('product_variants')
            .update({
              sku: cleanSku,
              title: v.title,
              price_minor: v.priceMinor,
              compare_at_price_minor: v.compareAtPriceMinor ?? null,
              currency: v.currency.toUpperCase(),
              track_inventory: nextType === 'physical' ? v.trackInventory : false,
              stock_qty: nextType === 'physical' ? v.stockQty : 0,
              is_active: v.isActive,
              image_url: sanitizeSafeMediaOrLinkUrl(v.imageUrl, false),
              updated_at: new Date().toISOString(),
            })
            .eq('id', v.id)
            .eq('product_id', id)
            .eq('tenant_id', ctx.tenantId);
          if (vUpErr) {
            return NextResponse.json(
              { error: vUpErr.code === '23505' ? `Duplicate SKU: ${cleanSku}` : 'Could not update variant' },
              { status: vUpErr.code === '23505' ? 409 : 500 }
            );
          }
          keptIds.push(v.id);
        } else {
          const { data: vIns, error: vInsErr } = await admin
            .from('product_variants')
            .insert({
              tenant_id: ctx.tenantId,
              product_id: id,
              sku: cleanSku,
              title: v.title,
              price_minor: v.priceMinor,
              compare_at_price_minor: v.compareAtPriceMinor ?? null,
              currency: v.currency.toUpperCase(),
              track_inventory: nextType === 'physical' ? v.trackInventory : false,
              stock_qty: nextType === 'physical' ? v.stockQty : 0,
              is_active: v.isActive,
              image_url: sanitizeSafeMediaOrLinkUrl(v.imageUrl, false),
            })
            .select('id')
            .single();
          if (vInsErr || !vIns) {
            return NextResponse.json(
              { error: vInsErr?.code === '23505' ? `Duplicate SKU: ${cleanSku}` : 'Could not add variant' },
              { status: vInsErr?.code === '23505' ? 409 : 500 }
            );
          }
          keptIds.push(vIns.id);
        }
      }
      // Remove any variants dropped by the editor cleanly (FK on order_items is SET NULL)
      if (keptIds.length > 0) {
        const { data: allVars } = await admin
          .from('product_variants')
          .select('id')
          .eq('product_id', id)
          .eq('tenant_id', ctx.tenantId);
        const dropIds = (allVars ?? []).map((x) => x.id).filter((x) => !keptIds.includes(x));
        if (dropIds.length > 0) {
          await admin.from('product_variants').delete().eq('tenant_id', ctx.tenantId).in('id', dropIds);
        }
      }
    }

    const { data: fresh } = await admin
      .from('products')
      .select(
        'id, name, description, item_type, category, fulfillment_mode, image_url, gallery_urls, service_duration_minutes, booking_service_id, payment_mode, deposit_value, is_featured, is_active, sort_order, created_at, updated_at, product_variants(id, sku, title, price_minor, compare_at_price_minor, currency, track_inventory, stock_qty, is_active, image_url)'
      )
      .eq('id', id)
      .eq('tenant_id', ctx.tenantId)
      .single();

    await admin.from('audit_logs').insert({
      tenant_id: ctx.tenantId,
      actor_user_id: ctx.userId,
      action: 'commerce.product_updated',
      target_type: 'product',
      target_id: id,
    });

    return NextResponse.json({ data: fresh });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function DELETE(
  _request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const ctx = await requirePermission('commerce:write');
    await requireFeature('commerce_catalog', ctx.tenantId);
    const { id } = await context.params;
    const admin = createServiceClient();

    const { data: deleted, error } = await admin
      .from('products')
      .delete()
      .eq('id', id)
      .eq('tenant_id', ctx.tenantId)
      .select('id, name')
      .maybeSingle();

    if (error || !deleted) return NextResponse.json({ error: 'Product not found' }, { status: 404 });

    await admin.from('audit_logs').insert({
      tenant_id: ctx.tenantId,
      actor_user_id: ctx.userId,
      action: 'commerce.product_deleted',
      target_type: 'product',
      target_id: id,
      metadata: { name: deleted.name },
    });

    return NextResponse.json({ ok: true, id: deleted.id });
  } catch (err) {
    return toErrorResponse(err);
  }
}
