import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { requirePermission } from '@/lib/tenancy/context';
import { toErrorResponse } from '@/lib/auth/account';
import { createClient } from '@/lib/supabase/server';
import { createServiceClient } from '@/lib/supabase/service';

const CreateCustomerPlanSchema = z.object({
  code: z.string().trim().toLowerCase().regex(/^[a-z0-9_-]{2,40}$/),
  name: z.string().trim().min(2).max(120),
  description: z.string().trim().max(400).default(''),
  priceMinor: z.number().int().nonnegative(),
  currency: z.string().regex(/^[A-Z]{3}$/).default('INR'),
  billingInterval: z.enum(['one_time', 'monthly', 'quarterly', 'annual']).default('one_time'),
});

const PatchCustomerPlanSchema = z.object({
  id: z.string().uuid(),
  name: z.string().trim().min(2).max(120).optional(),
  description: z.string().trim().max(400).optional(),
  priceMinor: z.number().int().nonnegative().optional(),
  currency: z.string().regex(/^[A-Z]{3}$/).optional(),
  billingInterval: z.enum(['one_time', 'monthly', 'quarterly', 'annual']).optional(),
  isActive: z.boolean().optional(),
});

/**
 * Tenant-owned Customer Pricing Plans (System B).
 * STRICTLY separate from BizVoxa platform SaaS `public.plans`!
 */
export async function GET() {
  try {
    const ctx = await requirePermission('payments:read');
    const supabase = await createClient();
    const { data, error } = await supabase
      .from('tenant_customer_plans')
      .select('id, tenant_id, code, name, description, price_minor, currency, billing_interval, is_active, created_at, updated_at')
      .eq('tenant_id', ctx.tenantId)
      .order('created_at', { ascending: false });

    if (error) return NextResponse.json({ error: 'Could not load customer plans' }, { status: 500 });
    return NextResponse.json({ data: data ?? [] });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function POST(request: NextRequest) {
  try {
    const ctx = await requirePermission('settings:write');
    const parsed = CreateCustomerPlanSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json({ error: 'Invalid customer plan payload', issues: parsed.error.flatten().fieldErrors }, { status: 400 });
    }

    const admin = createServiceClient();
    const { data, error } = await admin
      .from('tenant_customer_plans')
      .insert({
        tenant_id: ctx.tenantId,
        code: parsed.data.code,
        name: parsed.data.name,
        description: parsed.data.description,
        price_minor: parsed.data.priceMinor,
        currency: parsed.data.currency,
        billing_interval: parsed.data.billingInterval,
        is_active: true,
      })
      .select('*')
      .single();

    if (error || !data) {
      if (error?.code === '23505') return NextResponse.json({ error: 'Customer plan code already exists in this workspace.' }, { status: 409 });
      return NextResponse.json({ error: 'Could not create customer plan' }, { status: 500 });
    }

    await admin.from('audit_logs').insert({
      tenant_id: ctx.tenantId,
      actor_user_id: ctx.userId,
      action: 'tenant_customer_plan.created',
      target_type: 'tenant_customer_plan',
      target_id: data.id,
      metadata: { code: data.code, price_minor: data.price_minor, currency: data.currency },
    });

    return NextResponse.json({ ok: true, data }, { status: 201 });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function PATCH(request: NextRequest) {
  try {
    const ctx = await requirePermission('settings:write');
    const parsed = PatchCustomerPlanSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return NextResponse.json({ error: 'Invalid customer plan update payload' }, { status: 400 });

    const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
    if (parsed.data.name !== undefined) patch.name = parsed.data.name;
    if (parsed.data.description !== undefined) patch.description = parsed.data.description;
    if (parsed.data.priceMinor !== undefined) patch.price_minor = parsed.data.priceMinor;
    if (parsed.data.currency !== undefined) patch.currency = parsed.data.currency;
    if (parsed.data.billingInterval !== undefined) patch.billing_interval = parsed.data.billingInterval;
    if (parsed.data.isActive !== undefined) patch.is_active = parsed.data.isActive;

    const admin = createServiceClient();
    const { data, error } = await admin
      .from('tenant_customer_plans')
      .update(patch)
      .eq('id', parsed.data.id)
      .eq('tenant_id', ctx.tenantId)
      .select('*')
      .maybeSingle();

    if (error || !data) return NextResponse.json({ error: 'Customer plan not found' }, { status: 404 });
    return NextResponse.json({ ok: true, data });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const ctx = await requirePermission('settings:write');
    const id = (request.nextUrl.searchParams.get('id') ?? '').trim();
    if (!z.string().uuid().safeParse(id).success) return NextResponse.json({ error: 'Invalid id' }, { status: 400 });

    const admin = createServiceClient();
    const { data: deleted } = await admin
      .from('tenant_customer_plans')
      .delete()
      .eq('id', id)
      .eq('tenant_id', ctx.tenantId)
      .select('id, code')
      .maybeSingle();

    if (!deleted) return NextResponse.json({ error: 'Customer plan not found' }, { status: 404 });
    await admin.from('audit_logs').insert({
      tenant_id: ctx.tenantId,
      actor_user_id: ctx.userId,
      action: 'tenant_customer_plan.deleted',
      target_type: 'tenant_customer_plan',
      target_id: deleted.id,
      metadata: { code: deleted.code },
    });
    return NextResponse.json({ ok: true, deletedId: deleted.id });
  } catch (err) {
    return toErrorResponse(err);
  }
}
