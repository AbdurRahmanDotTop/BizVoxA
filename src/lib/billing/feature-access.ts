/**
 * Unified Subscription-Based Feature Access Control (Frontend + Backend Single Source of Truth).
 *
 * Uses `resolveTenantEntitlement()` (`tenant_entitlement_overrides` -> `plan_features` -> fail-closed)
 * so hiding sidebar links is NEVER the only safeguard — every gated API route enforces the exact
 * same entitlement check and returns structured `403 PLAN_UPGRADE_REQUIRED`.
 */

import { PlanUpgradeRequiredError } from '@/lib/auth/account';
import { resolveTenantContext } from '@/lib/tenancy/context';
import { createServiceClient } from '@/lib/supabase/service';
import { resolveTenantEntitlement } from './entitlement-resolver';

export interface PlanGatedModuleMeta {
  key: string;
  label: string;
  route: string;
  description: string;
}

export const PLAN_GATED_MODULES: Readonly<Record<string, PlanGatedModuleMeta>> = {
  marketing_broadcasts: {
    key: 'marketing_broadcasts',
    label: 'Marketing Broadcasts',
    route: '/broadcasts',
    description: 'Send approved WhatsApp template broadcasts with audience segments and delivery reports.',
  },
  drip_campaigns: {
    key: 'drip_campaigns',
    label: 'Drip Campaigns',
    route: '/broadcasts',
    description: 'Automated multi-step scheduled drip sequences with quiet-hour pacing.',
  },
  chatbot_automation: {
    key: 'chatbot_automation',
    label: 'Visual Automations & Chatbots',
    route: '/automations',
    description: 'No-code trigger-action automation builder and branching chatbot workflows.',
  },
  whatsapp_flows: {
    key: 'whatsapp_flows',
    label: 'WhatsApp Flows',
    route: '/flows',
    description: 'Encrypted native WhatsApp Flows forms and dynamic data-exchange endpoints.',
  },
  ai_agents_rag: {
    key: 'ai_agents_rag',
    label: 'AI Agents & RAG Knowledge Base',
    route: '/agents',
    description: 'Bring-your-own-key Gemini, OpenAI, Anthropic agents and grounded knowledge retrieval.',
  },
  whatsapp_booking: {
    key: 'whatsapp_booking',
    label: 'WhatsApp Booking & Seats',
    route: '/bookings',
    description: '7-step WhatsApp chat-based appointment, time-slot, and seat reservation engine.',
  },
  payment_links_qr: {
    key: 'payment_links_qr',
    label: 'Payment Links & UPI / QR',
    route: '/payments',
    description: 'Tenant-owned payment gateways, direct links, UPI/QR VPA, and offline verification.',
  },
  commerce_catalog: {
    key: 'commerce_catalog',
    label: 'Product Catalogue & Orders',
    route: '/commerce',
    description: 'Product catalog, variants, stock reservation, and WhatsApp order management.',
  },
  gst_invoices: {
    key: 'gst_invoices',
    label: 'GST Invoicing',
    route: '/payments',
    description: 'Sequential GST-ready tax invoices and CGST/SGST/IGST splits.',
  },
  public_api_webhooks: {
    key: 'public_api_webhooks',
    label: 'Public API & Outbound Webhooks',
    route: '/settings?tab=api',
    description: 'Scoped REST API keys and HMAC-signed outbound webhooks.',
  },
  agency_workspaces: {
    key: 'agency_workspaces',
    label: 'Agency Multi-Client Workspaces',
    route: '/agency',
    description: 'Manage multiple isolated client workspaces under one agency control plane.',
  },
};

export interface EligiblePlanRef {
  id: string;
  code: string;
  name: string;
}

export interface TenantFeatureMatrix {
  tenantId: string;
  currentPlan: EligiblePlanRef | null;
  subscriptionStatus: string | null;
  features: Record<string, { enabled: boolean; limitValue: number | null; source: string }>;
  eligiblePlansByFeature: Record<string, EligiblePlanRef[]>;
}

export async function getEligiblePlansForFeature(featureKey: string): Promise<EligiblePlanRef[]> {
  const admin = createServiceClient();
  const [{ data: pfRows }, { data: plans }] = await Promise.all([
    admin.from('plan_features').select('plan_id').eq('feature_key', featureKey).eq('enabled', true),
    admin
      .from('plans')
      .select('id, code, name, sort_order')
      .eq('is_active', true)
      .eq('is_public', true)
      .order('sort_order', { ascending: true }),
  ]);
  const allowedIds = new Set((pfRows ?? []).map((r) => r.plan_id));
  return (plans ?? [])
    .filter((p) => allowedIds.has(p.id))
    .map((p) => ({ id: p.id, code: p.code, name: p.name }));
}

export async function getTenantFeatureMatrix(tenantId: string): Promise<TenantFeatureMatrix> {
  const admin = createServiceClient();
  const [subRes, overridesRes, flagsRes, allPlanFeatRes, plansRes] = await Promise.all([
    admin
      .from('subscriptions')
      .select('plan_id, status')
      .eq('tenant_id', tenantId)
      .in('status', ['active', 'trialing', 'past_due'])
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle(),
    admin
      .from('tenant_entitlement_overrides')
      .select('feature_key, enabled, limit_value')
      .eq('tenant_id', tenantId),
    admin.from('feature_flags').select('key'),
    admin.from('plan_features').select('plan_id, feature_key, enabled, limit_value'),
    admin
      .from('plans')
      .select('id, code, name, is_active, is_public, sort_order')
      .eq('is_active', true)
      .eq('is_public', true)
      .order('sort_order', { ascending: true }),
  ]);

  const plans = plansRes.data ?? [];
  const planById = new Map(plans.map((p) => [p.id, p]));
  const currentPlanRow = subRes.data?.plan_id ? planById.get(subRes.data.plan_id) : undefined;
  const currentPlan: EligiblePlanRef | null = currentPlanRow
    ? { id: currentPlanRow.id, code: currentPlanRow.code, name: currentPlanRow.name }
    : null;

  const overrideMap = new Map((overridesRes.data ?? []).map((o) => [o.feature_key, o]));
  const currentPlanFeatMap = new Map<string, { enabled: boolean; limit_value: number | null }>();
  const eligiblePlansByFeature: Record<string, EligiblePlanRef[]> = {};

  for (const pf of allPlanFeatRes.data ?? []) {
    if (subRes.data?.plan_id && pf.plan_id === subRes.data.plan_id) {
      currentPlanFeatMap.set(pf.feature_key, {
        enabled: Boolean(pf.enabled),
        limit_value: pf.limit_value === null ? null : Number(pf.limit_value),
      });
    }
    if (pf.enabled) {
      const plan = planById.get(pf.plan_id);
      if (plan) {
        const list = eligiblePlansByFeature[pf.feature_key] ?? [];
        list.push({ id: plan.id, code: plan.code, name: plan.name });
        eligiblePlansByFeature[pf.feature_key] = list;
      }
    }
  }

  // Keep eligible plans sorted in plan order
  const orderMap = new Map(plans.map((p, i) => [p.id, i]));
  for (const key of Object.keys(eligiblePlansByFeature)) {
    eligiblePlansByFeature[key].sort((a, b) => (orderMap.get(a.id) ?? 99) - (orderMap.get(b.id) ?? 99));
  }

  const keys = new Set<string>([
    ...Object.keys(PLAN_GATED_MODULES),
    ...(flagsRes.data ?? []).map((f) => f.key),
  ]);

  const features: TenantFeatureMatrix['features'] = {};
  for (const key of keys) {
    const ov = overrideMap.get(key);
    const pf = currentPlanFeatMap.get(key);
    if (ov && (ov.enabled !== null || ov.limit_value !== null)) {
      features[key] = {
        enabled: ov.enabled !== null ? Boolean(ov.enabled) : Boolean(pf?.enabled ?? false),
        limitValue: ov.limit_value !== null ? Number(ov.limit_value) : (pf?.limit_value ?? null),
        source: 'tenant_override',
      };
    } else if (subRes.data?.plan_id) {
      features[key] = {
        enabled: Boolean(pf?.enabled ?? false),
        limitValue: pf?.limit_value ?? null,
        source: 'plan',
      };
    } else {
      features[key] = {
        enabled: false,
        limitValue: 0,
        source: 'no_subscription',
      };
    }
  }

  return {
    tenantId,
    currentPlan,
    subscriptionStatus: subRes.data?.status ?? null,
    features,
    eligiblePlansByFeature,
  };
}

export async function assertTenantFeature(tenantId: string, featureKey: string): Promise<void> {
  const decision = await resolveTenantEntitlement(tenantId, featureKey);
  if (decision.enabled) return;

  const admin = createServiceClient();
  const [subRes, eligiblePlans] = await Promise.all([
    admin
      .from('subscriptions')
      .select('plan_id')
      .eq('tenant_id', tenantId)
      .in('status', ['active', 'trialing', 'past_due'])
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle(),
    getEligiblePlansForFeature(featureKey),
  ]);

  let currentPlanName: string | null = null;
  if (subRes.data?.plan_id) {
    const { data: pl } = await admin.from('plans').select('name').eq('id', subRes.data.plan_id).maybeSingle();
    currentPlanName = pl?.name ?? null;
  }

  const meta = PLAN_GATED_MODULES[featureKey];
  throw new PlanUpgradeRequiredError({
    featureKey,
    featureLabel: meta?.label ?? featureKey.replace(/_/g, ' '),
    currentPlanName,
    eligiblePlans,
  });
}

/**
 * Enforces plan entitlement using the active tenant context (`requirePermission` routes).
 */
export async function requireFeature(featureKey: string, explicitTenantId?: string): Promise<string> {
  const tenantId = explicitTenantId ?? (await resolveTenantContext()).tenantId;
  await assertTenantFeature(tenantId, featureKey);
  return tenantId;
}

/**
 * Enforces plan entitlement for legacy `requireRole()` routes keyed by `profiles.account_id`.
 * Resolves `tenants.id` via `legacy_account_id` cleanly (no duplicate tenants).
 */
export async function requireAccountFeature(accountId: string, featureKey: string): Promise<void> {
  const admin = createServiceClient();
  const { data: tenant } = await admin
    .from('tenants')
    .select('id')
    .eq('legacy_account_id', accountId)
    .maybeSingle();

  const tenantId = tenant?.id ?? accountId;
  await assertTenantFeature(tenantId, featureKey);
}
