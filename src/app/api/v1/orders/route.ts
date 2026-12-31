import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { requirePermission } from '@/lib/tenancy/context';
import { requireFeature } from '@/lib/billing/feature-access';
import { toErrorResponse } from '@/lib/auth/account';
import { createClient } from '@/lib/supabase/server';
import { createServiceClient } from '@/lib/supabase/service';
import { recomputeOrderFromCatalog } from '@/lib/commerce/orders-and-calling';

const CreateOrderSchema = z.object({
  contactId: z.string().uuid().optional(),
  currency: z.string().regex(/^[A-Z]{3}$/).default('INR'),
  items: z
    .array(
      z.object({
        sku: z.string().trim().min(1).max(80),
        quantity: z.number().int().min(1).max(1000),
        clientClaimedPriceMinor: z.number().int().nonnegative().optional(),
      })
    )
    .min(1)
    .max(100),
});

export async function GET() {
  try {
    const ctx = await requirePermission('commerce:read');
    await requireFeature('commerce_catalog', ctx.tenantId);
    const supabase = await createClient();
    const { data, error } = await supabase
      .from('orders')
      .select('id, status, subtotal_minor, discount_minor, tax_minor, shipping_minor, total_minor, currency, created_at')
      .eq('tenant_id', ctx.tenantId)
      .order('created_at', { ascending: false });
    if (error) return NextResponse.json({ error: 'Could not load orders' }, { status: 500 });
    return NextResponse.json({ data: data ?? [] });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function POST(request: NextRequest) {
  try {
    const ctx = await requirePermission('commerce:write');
    await requireFeature('commerce_catalog', ctx.tenantId);
    const parsed = CreateOrderSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json(
        { error: 'Invalid order payload', issues: parsed.error.flatten().fieldErrors },
        { status: 400 }
      );
    }
    const supabase = await createClient();
    const skus = parsed.data.items.map((i) => i.sku);
    const { data: variants, error } = await supabase
      .from('product_variants')
      .select('id, sku, title, price_minor, currency, track_inventory, stock_qty, is_active')
      .eq('tenant_id', ctx.tenantId)
      .in('sku', skus);
    if (error) return NextResponse.json({ error: 'Catalog lookup failed' }, { status: 500 });

    const variantList = variants ?? [];
    const recomputed = recomputeOrderFromCatalog(
      parsed.data.items,
      variantList.map((v) => ({
        sku: v.sku,
        name: v.title,
        unitPriceMinor: v.price_minor,
        trackInventory: v.track_inventory,
        stockQty: v.stock_qty,
        isActive: v.is_active,
      }))
    );
    if (!recomputed.ok) {
      return NextResponse.json({ error: 'Order validation failed', issues: recomputed.issues }, { status: 409 });
    }
    if (recomputed.priceChanged) {
      return NextResponse.json(
        {
          error: 'Catalog price changed since cart creation; please re-confirm updated total.',
          updatedSubtotalMinor: recomputed.subtotalMinor,
          items: recomputed.items,
        },
        { status: 409 }
      );
    }

    const admin = createServiceClient();
    const { data: order, error: orderErr } = await admin
      .from('orders')
      .insert({
        tenant_id: ctx.tenantId,
        contact_id: parsed.data.contactId ?? null,
        status: 'draft',
        subtotal_minor: recomputed.subtotalMinor,
        discount_minor: 0,
        tax_minor: 0,
        shipping_minor: 0,
        total_minor: recomputed.subtotalMinor,
        currency: parsed.data.currency,
      })
      .select('id, status, subtotal_minor, discount_minor, tax_minor, shipping_minor, total_minor, currency, created_at')
      .single();

    if (orderErr || !order) {
      return NextResponse.json({ error: 'Could not create order' }, { status: 500 });
    }

    const variantIdBySku = new Map(variantList.map((v) => [v.sku, v.id]));
    const { error: itemsErr } = await admin.from('order_items').insert(
      recomputed.items.map((item) => ({
        order_id: order.id,
        variant_id: variantIdBySku.get(item.sku) ?? null,
        sku_snapshot: item.sku,
        name_snapshot: item.name,
        unit_price_minor_snapshot: item.unitPriceMinor,
        quantity: item.quantity,
        line_total_minor: item.lineTotalMinor,
      }))
    );

    if (itemsErr) {
      await admin.from('orders').delete().eq('id', order.id).eq('tenant_id', ctx.tenantId);
      return NextResponse.json({ error: 'Could not persist order items' }, { status: 500 });
    }

    return NextResponse.json({ data: { ...order, items: recomputed.items } }, { status: 201 });
  } catch (err) {
    return toErrorResponse(err);
  }
}
