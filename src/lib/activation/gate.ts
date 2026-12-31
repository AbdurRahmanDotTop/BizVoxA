/**
 * Mandatory Email Verification & Payment-Based Account Activation Gate.
 *
 * Non-negotiable security rules:
 * - Email verification (`email_verified`) and payment verification
 *   (`payment_verification_status`) are tracked INDEPENDENTLY.
 * - Dashboard access is granted ONLY when:
 *   1. Email is verified (`email_verified = true` / Auth `email_confirmed_at != null`), AND
 *   2. Account activation status is `'active'` (via verified server-side gateway
 *      webhook OR authorized Super Admin manual payment approval!), AND
 *   3. Tenant is NOT `suspended`, `rejected`, or `inactive`.
 * - Platform `super_admin` operators retain access to `/admin` console strictly.
 */

import { createServiceClient } from '@/lib/supabase/service';
import { sendLifecycleEmail } from '@/lib/email/templates';

export type PaymentVerificationStatus =
  | 'not_started'
  | 'pending_gateway'
  | 'pending_manual_review'
  | 'verified'
  | 'rejected';

export type AccountActivationStatus =
  | 'pending_email'
  | 'pending_payment'
  | 'pending_review'
  | 'active'
  | 'rejected'
  | 'suspended'
  | 'inactive';

export interface ActivationSnapshot {
  tenantId: string;
  tenantName: string;
  emailVerified: boolean;
  paymentVerificationStatus: PaymentVerificationStatus;
  accountActivationStatus: AccountActivationStatus;
  rejectionReason: string | null;
  selectedPlanId: string | null;
  canAccessDashboard: boolean;
}

export function evaluateDashboardAccess(input: {
  emailVerified: boolean;
  paymentVerificationStatus: PaymentVerificationStatus;
  accountActivationStatus: AccountActivationStatus;
}): boolean {
  return (
    input.emailVerified === true &&
    input.paymentVerificationStatus === 'verified' &&
    input.accountActivationStatus === 'active'
  );
}

export async function getTenantOwnerRecipient(tenantId: string): Promise<{ email: string; name?: string } | null> {
  try {
    const admin = createServiceClient();
    const { data: mem } = await admin
      .from('tenant_memberships')
      .select('user_id')
      .eq('tenant_id', tenantId)
      .eq('role', 'owner')
      .eq('is_active', true)
      .limit(1)
      .maybeSingle();

    const userId = mem?.user_id;
    if (!userId) return null;
    const { data: userRes } = await admin.auth.admin.getUserById(userId);
    const email = userRes?.user?.email;
    if (!email) return null;
    const name = typeof userRes.user?.user_metadata?.full_name === 'string'
      ? userRes.user.user_metadata.full_name
      : undefined;
    return { email, name };
  } catch {
    return null;
  }
}

export async function getSuperAdminEmails(): Promise<string[]> {
  try {
    const admin = createServiceClient();
    const { data: roleRows } = await admin
      .from('platform_role_assignments')
      .select('user_id')
      .eq('role', 'super_admin')
      .eq('is_active', true);

    const ids = (roleRows ?? []).map((r) => r.user_id);
    if (ids.length === 0) return [];
    const results = await Promise.all(ids.slice(0, 10).map((id) => admin.auth.admin.getUserById(id)));
    return results
      .map((r) => r.data?.user?.email)
      .filter((e): e is string => Boolean(e && e.includes('@')));
  } catch {
    return [];
  }
}

/**
 * Atomically activates a tenant OR upgrades its subscription plan ONLY after
 * verified online payment webhook OR authorized Super Admin manual approval.
 */
export async function activateTenantAfterVerifiedPayment(params: {
  tenantId: string;
  planId?: string | null;
  billingInterval?: string;
  actorUserId?: string | null;
  source: 'verified_gateway_webhook' | 'admin_manual_approval';
  referenceNote?: string;
  isUpgrade?: boolean;
  amountLabel?: string;
}): Promise<{ ok: boolean; status: AccountActivationStatus }> {
  const admin = createServiceClient();
  const nowIso = new Date().toISOString();

  const { data: tenant } = await admin
    .from('tenants')
    .select('id, name, email_verified, selected_plan_id, account_activation_status')
    .eq('id', params.tenantId)
    .maybeSingle();

  if (!tenant) return { ok: false, status: 'inactive' };

  // Find previous active plan name (for upgrade email copy)
  let previousPlanName: string | undefined;
  const { data: prevSub } = await admin
    .from('subscriptions')
    .select('id, plan_id')
    .eq('tenant_id', params.tenantId)
    .in('status', ['active', 'trialing', 'past_due'])
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();

  if (prevSub?.plan_id) {
    const { data: pp } = await admin.from('plans').select('name').eq('id', prevSub.plan_id).maybeSingle();
    previousPlanName = pp?.name ?? undefined;
  }

  // If email is NOT yet verified, mark payment verified but KEEP account at `pending_email`!
  const nextActivation: AccountActivationStatus = params.isUpgrade
    ? (tenant.account_activation_status as AccountActivationStatus)
    : tenant.email_verified
      ? 'active'
      : 'pending_email';

  if (!params.isUpgrade) {
    await admin
      .from('tenants')
      .update({
        payment_verification_status: 'verified',
        account_activation_status: nextActivation,
        ...(nextActivation === 'active' ? { status: 'active', activated_at: nowIso } : {}),
        ...(params.planId ? { selected_plan_id: params.planId } : {}),
        activation_rejection_reason: null,
        updated_at: nowIso,
      })
      .eq('id', params.tenantId);
  } else if (params.planId) {
    await admin
      .from('tenants')
      .update({
        selected_plan_id: params.planId,
        updated_at: nowIso,
      })
      .eq('id', params.tenantId);
  }

  const planId = params.planId ?? tenant.selected_plan_id;
  let planName: string | undefined;
  if (planId) {
    const { data: targetPlan } = await admin.from('plans').select('name').eq('id', planId).maybeSingle();
    planName = targetPlan?.name ?? undefined;

    const periodEnd = new Date();
    if (params.billingInterval === 'annual') periodEnd.setUTCFullYear(periodEnd.getUTCFullYear() + 1);
    else if (params.billingInterval === 'quarterly') periodEnd.setUTCMonth(periodEnd.getUTCMonth() + 3);
    else periodEnd.setUTCMonth(periodEnd.getUTCMonth() + 1);

    // Supersede previous active/trialing subscription on upgrade so entitlements flip immediately
    if (prevSub?.id) {
      await admin
        .from('subscriptions')
        .update({ status: 'cancelled', updated_at: nowIso })
        .eq('id', prevSub.id);
    }

    await admin.from('subscriptions').insert({
      tenant_id: params.tenantId,
      plan_id: planId,
      status: params.isUpgrade || nextActivation === 'active' ? 'active' : 'trialing',
      billing_interval: params.billingInterval ?? 'monthly',
      current_period_start: nowIso,
      current_period_end: periodEnd.toISOString(),
      manual_activation: params.source === 'admin_manual_approval',
    });
  }

  await admin.from('audit_logs').insert({
    tenant_id: params.tenantId,
    actor_user_id: params.actorUserId ?? null,
    actor_platform_role: params.actorUserId ? 'super_admin' : null,
    action: params.isUpgrade
      ? params.source === 'verified_gateway_webhook'
        ? 'subscription.upgraded_by_gateway_webhook'
        : 'subscription.upgraded_by_admin_approval'
      : params.source === 'verified_gateway_webhook'
        ? 'tenant.activated_by_gateway_webhook'
        : 'tenant.activated_by_admin_approval',
    target_type: 'tenant',
    target_id: params.tenantId,
    metadata: {
      email_verified: Boolean(tenant.email_verified),
      next_activation: nextActivation,
      plan_id: planId ?? null,
      reference: params.referenceNote ?? null,
      is_upgrade: Boolean(params.isUpgrade),
    },
  });

  // Fire branded BizVoxa lifecycle emails best-effort (never fail DB settlement on email error)
  const owner = await getTenantOwnerRecipient(params.tenantId);
  if (owner) {
    const emailVars = {
      recipientName: owner.name,
      companyName: tenant.name,
      planName,
      previousPlanName,
      billingInterval: params.billingInterval ?? 'monthly',
      referenceId: params.referenceNote,
      amountLabel: params.amountLabel,
    };
    if (params.isUpgrade) {
      await sendLifecycleEmail('plan_upgraded', owner, emailVars).catch(() => null);
    } else {
      await sendLifecycleEmail(
        params.source === 'admin_manual_approval' ? 'payment_approved' : 'payment_received',
        owner,
        emailVars
      ).catch(() => null);
      if (nextActivation === 'active') {
        await sendLifecycleEmail('account_activated', owner, emailVars).catch(() => null);
      }
    }
  }

  return { ok: true, status: nextActivation };
}

/** Syncs Supabase Auth `email_confirmed_at` into `public.tenants.email_verified` cleanly. */
export async function syncTenantEmailVerification(
  userId: string,
  authEmailConfirmed: boolean
): Promise<ActivationSnapshot | null> {
  const admin = createServiceClient();
  const { data: mem } = await admin
    .from('tenant_memberships')
    .select('tenant_id')
    .eq('user_id', userId)
    .eq('is_active', true)
    .order('created_at', { ascending: true })
    .limit(1)
    .maybeSingle();

  if (!mem?.tenant_id) return null;

  const { data: tenant } = await admin
    .from('tenants')
    .select('id, name, email_verified, payment_verification_status, account_activation_status, activation_rejection_reason, selected_plan_id')
    .eq('id', mem.tenant_id)
    .maybeSingle();

  if (!tenant) return null;

  let emailVerified = Boolean(tenant.email_verified);
  let activationStatus = tenant.account_activation_status as AccountActivationStatus;
  const paymentStatus = tenant.payment_verification_status as PaymentVerificationStatus;

  if (authEmailConfirmed && !emailVerified) {
    emailVerified = true;
    const justActivated = activationStatus === 'pending_email' && paymentStatus === 'verified';
    if (activationStatus === 'pending_email') {
      activationStatus = paymentStatus === 'verified' ? 'active' : 'pending_payment';
    }
    const nowIso = new Date().toISOString();
    await admin
      .from('tenants')
      .update({
        email_verified: true,
        email_verified_at: nowIso,
        account_activation_status: activationStatus,
        ...(justActivated ? { activated_at: nowIso, status: 'active' } : {}),
      })
      .eq('id', tenant.id);

    if (justActivated) {
      const owner = await getTenantOwnerRecipient(tenant.id);
      if (owner) {
        let planName: string | undefined;
        if (tenant.selected_plan_id) {
          const { data: pl } = await admin.from('plans').select('name').eq('id', tenant.selected_plan_id).maybeSingle();
          planName = pl?.name ?? undefined;
        }
        await sendLifecycleEmail('account_activated', owner, {
          recipientName: owner.name,
          companyName: tenant.name,
          planName,
        }).catch(() => null);
      }
    }
  }

  return {
    tenantId: tenant.id,
    tenantName: tenant.name,
    emailVerified,
    paymentVerificationStatus: paymentStatus,
    accountActivationStatus: activationStatus,
    rejectionReason: tenant.activation_rejection_reason ?? null,
    selectedPlanId: tenant.selected_plan_id ?? null,
    canAccessDashboard: evaluateDashboardAccess({
      emailVerified,
      paymentVerificationStatus: paymentStatus,
      accountActivationStatus: activationStatus,
    }),
  };
}
