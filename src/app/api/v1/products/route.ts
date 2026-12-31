import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { requirePermission } from '@/lib/tenancy/context';
import { requireFeature } from '@/lib/billing/feature-access';
import { toErrorResponse } from '@/lib/auth/account';
import { createClient } from '@/lib/supabase/server';
import { createServiceClient } from '@/lib/supabase/service';

const CreateProductSchema = z.object({
  name: z.string().trim().min(2).max(160),
  description: z.string().trim().max(2000).default(''),
  fulfillmentMode: z.enum(['pickup', 'delivery', 'digital']).default('delivery'),
});

export async function GET() {
  try {
    const ctx = await requirePermission('commerce:read');
    await requireFeature('commerce_catalog', ctx.tenantId);
    const supabase = await createClient();
    const { data, error } = await supabase
      .from('products')
      .select('id, name, description, fulfillment_mode, is_active, created_at')
      .eq('tenant_id', ctx.tenantId)
      .order('created_at', { ascending: false });
    if (error) return NextResponse.json({ error: 'Could not load products' }, { status: 500 });
    return NextResponse.json({ data: data ?? [] });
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
      return NextResponse.json({ error: 'Invalid product payload' }, { status: 400 });
    }
    const admin = createServiceClient();
    const { data, error } = await admin
      .from('products')
      .insert({
        tenant_id: ctx.tenantId,
        name: parsed.data.name,
        description: parsed.data.description,
        fulfillment_mode: parsed.data.fulfillmentMode,
      })
      .select('id, name, fulfillment_mode, is_active')
      .single();
    if (error) return NextResponse.json({ error: 'Could not create product' }, { status: 500 });
    return NextResponse.json({ data }, { status: 201 });
  } catch (err) {
    return toErrorResponse(err);
  }
}
