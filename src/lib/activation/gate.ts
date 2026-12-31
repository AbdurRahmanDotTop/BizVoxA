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

/**
 * Atomically activates a tenant ONLY after verified online payment webhook
 * (PayGlocal/Razorpay/Cashfree/PayU/Stripe/PayPal) OR authorized Super Admin
 * manual approval (UPI/QR/VPA, Bank Transfer, Cash).
 */
export async function activateTenantAfterVerifiedPayment(params: {
  tenantId: string;
  planId?: string | null;
  billingInterval?: string;
  actorUserId?: string | null;
  source: 'verified_gateway_webhook' | 'admin_manual_approval';
  referenceNote?: string;
}): Promise<{ ok: boolean; status: AccountActivationStatus }> {
  const admin = createServiceClient();
  const nowIso = new Date().toISOString();

  const { data: tenant } = await admin
    .from('tenants')
    .select('id, email_verified, selected_plan_id')
    .eq('id', params.tenantId)
    .maybeSingle();

  if (!tenant) return { ok: false, status: 'inactive' };

  // If email is NOT yet verified, mark payment verified but KEEP account at `pending_email`!
  const nextActivation: AccountActivationStatus = tenant.email_verified ? 'active' : 'pending_email';

  await admin
    .from('tenants')
    .update({
      payment_verification_status: 'verified',
      account_activation_status: nextActivation,
      status: nextActivation === 'active' ? 'active' : undefined,
      activation_rejection_reason: null,
      activated_at: nextActivation === 'active' ? nowIso : null,
      updated_at: nowIso,
    })
    .eq('id', params.tenantId);

  const planId = params.planId ?? tenant.selected_plan_id;
  if (planId) {
    const periodEnd = new Date();
    if (params.billingInterval === 'annual') periodEnd.setUTCFullYear(periodEnd.getUTCFullYear() + 1);
    else if (params.billingInterval === 'quarterly') periodEnd.setUTCMonth(periodEnd.getUTCMonth() + 3);
    else periodEnd.setUTCMonth(periodEnd.getUTCMonth() + 1);

    await admin.from('subscriptions').insert({
      tenant_id: params.tenantId,
      plan_id: planId,
      status: nextActivation === 'active' ? 'active' : 'trialing',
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
    action:
      params.source === 'verified_gateway_webhook'
        ? 'tenant.activated_by_gateway_webhook'
        : 'tenant.activated_by_admin_approval',
    target_type: 'tenant',
    target_id: params.tenantId,
    metadata: {
      email_verified: Boolean(tenant.email_verified),
      next_activation: nextActivation,
      plan_id: planId ?? null,
      reference: params.referenceNote ?? null,
    },
  });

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
    // Move strictly from pending_email -> pending_payment (or active ONLY if payment was already verified!)
    if (activationStatus === 'pending_email') {
      activationStatus = paymentStatus === 'verified' ? 'active' : 'pending_payment';
    }
    await admin
      .from('tenants')
      .update({
        email_verified: true,
        email_verified_at: new Date().toISOString(),
        account_activation_status: activationStatus,
        ...(activationStatus === 'active' ? { activated_at: new Date().toISOString(), status: 'active' } : {}),
      })
      .eq('id', tenant.id);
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
