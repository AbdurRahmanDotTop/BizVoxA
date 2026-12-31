import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { requirePlatformRole } from '@/lib/auth/platform';
import { toErrorResponse } from '@/lib/auth/account';
import { createServiceClient } from '@/lib/supabase/service';

const CreateSubSchema = z.object({
  tenantId: z.string().uuid(),
  planId: z.string().uuid(),
  status: z.enum(['trialing', 'active', 'past_due', 'suspended', 'cancelled']).default('active'),
  billingInterval: z.enum(['monthly', 'quarterly', 'annual', 'custom']).default('monthly'),
});

const UpdateSubSchema = z.object({
  id: z.string().uuid(),
  planId: z.string().uuid().optional(),
  status: z.enum(['trialing', 'active', 'past_due', 'suspended', 'cancelled']).optional(),
  billingInterval: z.enum(['monthly', 'quarterly', 'annual', 'custom']).optional(),
});

export async function POST(request: NextRequest) {
  try {
    const operator = await requirePlatformRole('super_admin');
    const parsed = CreateSubSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return NextResponse.json({ error: 'Invalid subscription payload' }, { status: 400 });
    const admin = createServiceClient();
    const { data, error } = await admin
      .from('subscriptions')
      .insert({
        tenant_id: parsed.data.tenantId,
        plan_id: parsed.data.planId,
        status: parsed.data.status,
        billing_interval: parsed.data.billingInterval,
        manual_activation: true,
      })
      .select('*')
      .single();
    if (error || !data) return NextResponse.json({ error: 'Could not create subscription' }, { status: 500 });

    await admin.from('audit_logs').insert({
      tenant_id: parsed.data.tenantId,
      actor_user_id: operator.userId,
      actor_platform_role: 'super_admin',
      action: 'subscription.created',
      target_type: 'subscription',
      target_id: data.id,
      metadata: parsed.data,
    });
    return NextResponse.json({ ok: true, data }, { status: 201 });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function PATCH(request: NextRequest) {
  try {
    const operator = await requirePlatformRole('super_admin');
    const parsed = UpdateSubSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return NextResponse.json({ error: 'Invalid subscription update payload' }, { status: 400 });
    const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
    if (parsed.data.planId) patch.plan_id = parsed.data.planId;
    if (parsed.data.status) patch.status = parsed.data.status;
    if (parsed.data.billingInterval) patch.billing_interval = parsed.data.billingInterval;
    if (parsed.data.status === 'cancelled') patch.cancelled_at = new Date().toISOString();

    const admin = createServiceClient();
    const { data, error } = await admin.from('subscriptions').update(patch).eq('id', parsed.data.id).select('*').maybeSingle();
    if (error) return NextResponse.json({ error: 'Could not update subscription' }, { status: 500 });
    if (!data) return NextResponse.json({ error: 'Subscription not found' }, { status: 404 });

    await admin.from('audit_logs').insert({
      tenant_id: data.tenant_id,
      actor_user_id: operator.userId,
      actor_platform_role: 'super_admin',
      action: 'subscription.updated',
      target_type: 'subscription',
      target_id: data.id,
      metadata: parsed.data,
    });
    return NextResponse.json({ ok: true, data });
  } catch (err) {
    return toErrorResponse(err);
  }
}
