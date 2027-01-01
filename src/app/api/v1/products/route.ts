import crypto from 'node:crypto';
import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { requirePermission } from '@/lib/tenancy/context';
import { requireFeature } from '@/lib/billing/feature-access';
import { toErrorResponse } from '@/lib/auth/account';
import { createClient } from '@/lib/supabase/server';
import { createServiceClient } from '@/lib/supabase/service';
import {
  CommercePaymentModeSchema,
  FulfillmentModeSchema,
  ItemTypeSchema,
  sanitizeSafeMediaOrLinkUrl,
} from '@/lib/commerce/store-config';

const VariantInputSchema = z.object({
  id: z.string().uuid().optional(),
  sku: z.string().trim().min(1).max(80).optional(),
  title: z.string().trim().min(1).max(120).default('Default'),
  priceMinor: z.number().int().min(0).max(1_000_000_000),
  compareAtPriceMinor: z.number().int().min(0).max(1_000_000_000).nullable().optional(),
  currency: z.string().regex(/^[A-Z]{3}$/).default('INR'),
  trackInventory: z.boolean().default(false),
  stockQty: z.number().int().min(0).max(1_000_000).default(0),
  isActive: z.boolean().default(true),
  imageUrl: z.string().trim().max(1000).nullable().optional(),
});

const CreateProductSchema = z.object({
  name: z.string().trim().min(2).max(160),
  description: z.string().trim().max(3000).default(''),
  itemType: ItemTypeSchema.default('physical'),
  category: z.string().trim().max(100).default(''),
  fulfillmentMode: FulfillmentModeSchema.default('delivery'),
  imageUrl: z.string().trim().max(1000).nullable().optional(),
  galleryUrls: z.array(z.string().trim().max(1000)).max(8).default([]),
  serviceDurationMinutes: z.number().int().min(5).max(1440).nullable().optional(),
  bookingServiceId: z.string().uuid().nullable().optional(),
  paymentMode: CommercePaymentModeSchema.default('online_full'),
  depositValue: z.number().int().min(0).max(1_000_000_000).default(0),
  isFeatured: z.boolean().default(false),
  isActive: z.boolean().default(true),
  sortOrder: z.number().int().min(0).max(10000).default(0),
  // Quick-create single SKU shorthand (optional when `variants` array is supplied)
  sku: z.string().trim().max(80).optional(),
  priceMinor: z.number().int().min(0).max(1_000_000_000).optional(),
  compareAtPriceMinor: z.number().int().min(0).max(1_000_000_000).nullable().optional(),
  currency: z.string().regex(/^[A-Z]{3}$/).optional(),
  trackInventory: z.boolean().optional(),
  stockQty: z.number().int().min(0).max(1_000_000).optional(),
  variants: z.array(VariantInputSchema).max(30).optional(),
});

function autoSku(name: string): string {
  const stem = name.toUpperCase().replace(/[^A-Z0-9]+/g, '').slice(0, 6) || 'ITEM';
  return `${stem}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
}

export async function GET(request: NextRequest) {
  try {
    const ctx = await requirePermission('commerce:read');
    await requireFeature('commerce_catalog', ctx.tenantId);
    const supabase = await createClient();
    const itemTypeFilter = request.nextUrl.searchParams.get('itemType');
    const search = (request.nextUrl.searchParams.get('search') ?? '').trim().toLowerCase();

    let query = supabase
      .from('products')
      .select(
        'id, name, description, item_type, category, fulfillment_mode, image_url, gallery_urls, service_duration_minutes, booking_service_id, payment_mode, deposit_value, is_featured, is_active, sort_order, created_at, updated_at, product_variants(id, sku, title, price_minor, compare_at_price_minor, currency, track_inventory, stock_qty, is_active, image_url)'
      )
      .eq('tenant_id', ctx.tenantId)
      .order('sort_order', { ascending: true })
      .order('created_at', { ascending: false });

    if (itemTypeFilter && ['physical', 'digital', 'service'].includes(itemTypeFilter)) {
      query = query.eq('item_type', itemTypeFilter);
    }

    const { data, error } = await query;
    if (error) return NextResponse.json({ error: 'Could not load products' }, { status: 500 });

    const filtered = search
      ? (data ?? []).filter(
          (p) =>
            p.name.toLowerCase().includes(search) ||
            (p.category ?? '').toLowerCase().includes(search) ||
            (p.description ?? '').toLowerCase().includes(search) ||
            ((p.product_variants ?? []) as Array<{ sku?: string }>).some((v) =>
              (v.sku ?? '').toLowerCase().includes(search)
            )
        )
      : (data ?? []);

    return NextResponse.json({ data: filtered });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function POST(request: NextRequest) {
  try {
    const ctx = await requirePermission('commerce:write');
    await requireFeature('commerce_catalog', ctx.tenantId);
    const parsed = CreateProductSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? 'Invalid product payload', issues: parsed.error.flatten().fieldErrors },
        { status: 400 }
      );
    }

    const d = parsed.data;
    const admin = createServiceClient();

    // Ensure bookingServiceId belongs to the SAME tenant if provided
    if (d.bookingServiceId) {
      const { data: bs } = await admin
        .from('booking_services')
        .select('id')
        .eq('id', d.bookingServiceId)
        .eq('tenant_id', ctx.tenantId)
        .maybeSingle();
      if (!bs) {
        return NextResponse.json({ error: 'Linked booking service not found in your workspace.' }, { status: 404 });
      }
    }

    const safeImg = sanitizeSafeMediaOrLinkUrl(d.imageUrl, false);
    const safeGallery = d.galleryUrls
      .map((u) => sanitizeSafeMediaOrLinkUrl(u, false))
      .filter((u): u is string => Boolean(u));

    const fulfillmentMode =
      d.itemType === 'digital' || d.itemType === 'service' ? 'digital' : d.fulfillmentMode;

    const { data: product, error: prodErr } = await admin
      .from('products')
      .insert({
        tenant_id: ctx.tenantId,
        name: d.name,
        description: d.description,
        item_type: d.itemType,
        category: d.category,
        fulfillment_mode: fulfillmentMode,
        image_url: safeImg,
        gallery_urls: safeGallery,
        service_duration_minutes: d.itemType === 'service' ? (d.serviceDurationMinutes ?? 30) : null,
        booking_service_id: d.bookingServiceId ?? null,
        payment_mode: d.paymentMode,
        deposit_value: d.depositValue,
        is_featured: d.isFeatured,
        is_active: d.isActive,
        sort_order: d.sortOrder,
      })
      .select(
        'id, name, description, item_type, category, fulfillment_mode, image_url, gallery_urls, service_duration_minutes, booking_service_id, payment_mode, deposit_value, is_featured, is_active, sort_order, created_at, updated_at'
      )
      .single();

    if (prodErr || !product) {
      return NextResponse.json({ error: 'Could not create product' }, { status: 500 });
    }

    // Create variants (explicit list OR shorthand default variant whenever priceMinor/sku passed OR always create default!)
    const variantInputs =
      d.variants && d.variants.length > 0
        ? d.variants
        : d.priceMinor !== undefined || d.sku
          ? [
              {
                sku: d.sku || autoSku(d.name),
                title: 'Default',
                priceMinor: d.priceMinor ?? 0,
                compareAtPriceMinor: d.compareAtPriceMinor ?? null,
                currency: d.currency ?? 'INR',
                trackInventory: d.itemType === 'physical' ? Boolean(d.trackInventory) : false,
                stockQty: d.itemType === 'physical' ? (d.stockQty ?? 0) : 0,
                isActive: true,
                imageUrl: null,
              },
            ]
          : [];

    let createdVariants: unknown[] = [];
    if (variantInputs.length > 0) {
      const rows = variantInputs.map((v) => ({
        tenant_id: ctx.tenantId,
        product_id: product.id,
        sku: (v.sku?.trim() || autoSku(d.name)).toUpperCase(),
        title: v.title,
        price_minor: v.priceMinor,
        compare_at_price_minor: v.compareAtPriceMinor ?? null,
        currency: v.currency.toUpperCase(),
        track_inventory: d.itemType === 'physical' ? v.trackInventory : false,
        stock_qty: d.itemType === 'physical' ? v.stockQty : 0,
        is_active: v.isActive,
        image_url: sanitizeSafeMediaOrLinkUrl(v.imageUrl, false),
      }));
      const { data: vData, error: vErr } = await admin
        .from('product_variants')
        .insert(rows)
        .select('id, sku, title, price_minor, compare_at_price_minor, currency, track_inventory, stock_qty, is_active, image_url');
      if (vErr) {
        await admin.from('products').delete().eq('id', product.id).eq('tenant_id', ctx.tenantId);
        return NextResponse.json(
          { error: vErr.code === '23505' ? 'A variant with that SKU already exists in your catalogue.' : 'Could not create product variant.' },
          { status: vErr.code === '23505' ? 409 : 500 }
        );
      }
      createdVariants = vData ?? [];
    }

    await admin.from('audit_logs').insert({
      tenant_id: ctx.tenantId,
      actor_user_id: ctx.userId,
      action: 'commerce.product_created',
      target_type: 'product',
      target_id: product.id,
      metadata: { name: d.name, itemType: d.itemType, variantCount: createdVariants.length },
    });

    return NextResponse.json({ data: { ...product, product_variants: createdVariants } }, { status: 201 });
  } catch (err) {
    return toErrorResponse(err);
  }
}
