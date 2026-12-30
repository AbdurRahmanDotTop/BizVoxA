import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { requirePermission } from '@/lib/tenancy/context';
import { toErrorResponse } from '@/lib/auth/account';
import { createClient } from '@/lib/supabase/server';
import { recomputeOrderFromCatalog } from '@/lib/commerce/orders-and-calling';

const CreateOrderSchema = z.object({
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
    const parsed = CreateOrderSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json({ error: 'Invalid order payload' }, { status: 400 });
    }
    const supabase = await createClient();
    const skus = parsed.data.items.map((i) => i.sku);
    const { data: variants, error } = await supabase
      .from('product_variants')
      .select('sku, title, price_minor, track_inventory, stock_qty, is_active')
      .eq('tenant_id', ctx.tenantId)
      .in('sku', skus);
    if (error) return NextResponse.json({ error: 'Catalog lookup failed' }, { status: 500 });

    const recomputed = recomputeOrderFromCatalog(
      parsed.data.items,
      (variants ?? []).map((v) => ({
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

    return NextResponse.json({ data: recomputed }, { status: 201 });
  } catch (err) {
    return toErrorResponse(err);
  }
}
