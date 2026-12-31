import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { requirePlatformRole } from '@/lib/auth/platform';
import { toErrorResponse } from '@/lib/auth/account';
import { createServiceClient } from '@/lib/supabase/service';

const UpsertPlanFeatureSchema = z.object({
  kind: z.literal('plan_feature'),
  planId: z.string().uuid(),
  featureKey: z.string().trim().min(2).max(80),
  enabled: z.boolean(),
  limitValue: z.number().int().nonnegative().nullable(),
});

const UpsertTenantOverrideSchema = z.object({
  kind: z.literal('tenant_override'),
  tenantId: z.string().uuid(),
  featureKey: z.string().trim().min(2).max(80),
  enabled: z.boolean().nullable(),
  limitValue: z.number().int().nonnegative().nullable(),
  notes: z.string().trim().max(300).default(''),
});

/** Super Admin Full CRUD for Plan-Wise Feature Entitlements & Tenant-Specific Overrides. */
export async function GET(request: NextRequest) {
  try {
    await requirePlatformRole('super_admin');
    const tenantId = request.nextUrl.searchParams.get('tenantId');
    const admin = createServiceClient();

    const [flagsRes, plansRes, pfRes, ovRes] = await Promise.all([
      admin.from('feature_flags').select('key, description, default_enabled').order('key'),
      admin.from('plans').select('id, code, name').order('sort_order'),
      admin.from('plan_features').select('plan_id, feature_key, enabled, limit_value'),
      tenantId && z.string().uuid().safeParse(tenantId).success
        ? admin.from('tenant_entitlement_overrides').select('*').eq('tenant_id', tenantId)
        : admin.from('tenant_entitlement_overrides').select('*').order('updated_at', { ascending: false }).limit(200),
    ]);

    return NextResponse.json({
      features: flagsRes.data ?? [],
      plans: plansRes.data ?? [],
      planFeatures: pfRes.data ?? [],
      overrides: ovRes.data ?? [],
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function PUT(request: NextRequest) {
  try {
    const operator = await requirePlatformRole('super_admin');
    const raw = await request.json().catch(() => null);
    const admin = createServiceClient();

    if (raw?.kind === 'plan_feature') {
      const parsed = UpsertPlanFeatureSchema.safeParse(raw);
      if (!parsed.success) return NextResponse.json({ error: 'Invalid plan feature payload' }, { status: 400 });
      const { error } = await admin.from('plan_features').upsert(
        {
          plan_id: parsed.data.planId,
          feature_key: parsed.data.featureKey,
          enabled: parsed.data.enabled,
          limit_value: parsed.data.limitValue,
        },
        { onConflict: 'plan_id,feature_key' }
      );
      if (error) return NextResponse.json({ error: 'Could not save plan entitlement' }, { status: 500 });
      await admin.from('audit_logs').insert({
        tenant_id: null,
        actor_user_id: operator.userId,
        actor_platform_role: 'super_admin',
        action: 'plan_entitlement.updated',
        target_type: 'plan',
        target_id: parsed.data.planId,
        metadata: { feature_key: parsed.data.featureKey, enabled: parsed.data.enabled, limit_value: parsed.data.limitValue },
      });
      return NextResponse.json({ ok: true });
    }

    const parsed = UpsertTenantOverrideSchema.safeParse(raw);
    if (!parsed.success) return NextResponse.json({ error: 'Invalid tenant override payload' }, { status: 400 });
    const { error } = await admin.from('tenant_entitlement_overrides').upsert(
      {
        tenant_id: parsed.data.tenantId,
        feature_key: parsed.data.featureKey,
        enabled: parsed.data.enabled,
        limit_value: parsed.data.limitValue,
        notes: parsed.data.notes,
        updated_by: operator.userId,
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'tenant_id,feature_key' }
    );
    if (error) return NextResponse.json({ error: 'Could not save tenant override' }, { status: 500 });
    await admin.from('audit_logs').insert({
      tenant_id: parsed.data.tenantId,
      actor_user_id: operator.userId,
      actor_platform_role: 'super_admin',
      action: 'tenant_entitlement_override.updated',
      target_type: 'tenant',
      target_id: parsed.data.tenantId,
      metadata: { feature_key: parsed.data.featureKey, enabled: parsed.data.enabled, limit_value: parsed.data.limitValue },
    });
    return NextResponse.json({ ok: true });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const operator = await requirePlatformRole('super_admin');
    const tenantId = (request.nextUrl.searchParams.get('tenantId') ?? '').trim();
    const featureKey = (request.nextUrl.searchParams.get('featureKey') ?? '').trim();
    if (!z.string().uuid().safeParse(tenantId).success || !featureKey) {
      return NextResponse.json({ error: 'Invalid override key' }, { status: 400 });
    }
    const admin = createServiceClient();
    await admin.from('tenant_entitlement_overrides').delete().eq('tenant_id', tenantId).eq('feature_key', featureKey);
    await admin.from('audit_logs').insert({
      tenant_id: tenantId,
      actor_user_id: operator.userId,
      actor_platform_role: 'super_admin',
      action: 'tenant_entitlement_override.deleted',
      target_type: 'tenant',
      target_id: tenantId,
      metadata: { feature_key: featureKey },
    });
    return NextResponse.json({ ok: true });
  } catch (err) {
    return toErrorResponse(err);
  }
}
