/**
 * Runtime Plan Entitlement & Tenant-Specific Override Resolver.
 * Priority: tenant_entitlement_overrides -> plan_features -> feature_flags.default_enabled
 */

import { createServiceClient } from '@/lib/supabase/service';

export interface ResolvedEntitlement {
  featureKey: string;
  enabled: boolean;
  limitValue: number | null;
  source: 'tenant_override' | 'plan' | 'global_default';
}

export async function resolveTenantEntitlement(
  tenantId: string,
  featureKey: string
): Promise<ResolvedEntitlement> {
  const admin = createServiceClient();

  const [overrideRes, subRes, flagRes] = await Promise.all([
    admin
      .from('tenant_entitlement_overrides')
      .select('enabled, limit_value')
      .eq('tenant_id', tenantId)
      .eq('feature_key', featureKey)
      .maybeSingle(),
    admin
      .from('subscriptions')
      .select('plan_id')
      .eq('tenant_id', tenantId)
      .in('status', ['active', 'trialing', 'past_due'])
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle(),
    admin
      .from('feature_flags')
      .select('default_enabled')
      .eq('key', featureKey)
      .maybeSingle(),
  ]);

  let planFeat: { enabled: boolean; limit_value: number | null } | null = null;
  if (subRes.data?.plan_id) {
    const { data } = await admin
      .from('plan_features')
      .select('enabled, limit_value')
      .eq('plan_id', subRes.data.plan_id)
      .eq('feature_key', featureKey)
      .maybeSingle();
    planFeat = data ?? null;
  }

  const ov = overrideRes.data;
  if (ov && (ov.enabled !== null || ov.limit_value !== null)) {
    return {
      featureKey,
      enabled: ov.enabled !== null ? Boolean(ov.enabled) : (planFeat ? Boolean(planFeat.enabled) : Boolean(flagRes.data?.default_enabled)),
      limitValue: ov.limit_value !== null ? Number(ov.limit_value) : (planFeat?.limit_value ?? null),
      source: 'tenant_override',
    };
  }

  if (planFeat) {
    return {
      featureKey,
      enabled: Boolean(planFeat.enabled),
      limitValue: planFeat.limit_value === null ? null : Number(planFeat.limit_value),
      source: 'plan',
    };
  }

  return {
    featureKey,
    enabled: Boolean(flagRes.data?.default_enabled),
    limitValue: null,
    source: 'global_default',
  };
}
