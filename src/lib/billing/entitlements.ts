/**
 * BizVoxa Plans, Entitlements, Subscription State Machine & Atomic Metering
 * (PRD-02 §§6.2, 7.1–7.2, 8.7, 13.8; PRD-P1 §P1.4).
 *
 * CRITICAL: NO invented rupee prices. Unapproved prices are `null` and displayed
 * as admin-managed placeholders until the owner approves final pricing.
 */

export type PlanCode = 'starter' | 'growth' | 'business' | 'agency' | 'enterprise';

export type SubscriptionStatus =
  | 'trialing'
  | 'active'
  | 'past_due'
  | 'suspended'
  | 'cancelled';

export interface EntitlementDecision {
  allowed: boolean;
  reason?: 'feature_disabled' | 'quota_exceeded' | 'subscription_suspended' | 'subscription_cancelled';
  limit?: number | null;
  used?: number;
}

const ALLOWED_TRANSITIONS: Record<SubscriptionStatus, ReadonlySet<SubscriptionStatus>> = {
  trialing: new Set(['active', 'past_due', 'cancelled', 'suspended']),
  active: new Set(['past_due', 'suspended', 'cancelled']),
  past_due: new Set(['active', 'suspended', 'cancelled']),
  suspended: new Set(['active', 'cancelled']),
  cancelled: new Set(['active']),
};

export function canTransitionSubscription(
  from: SubscriptionStatus,
  to: SubscriptionStatus
): boolean {
  if (from === to) return true;
  return ALLOWED_TRANSITIONS[from].has(to);
}

export function assertSubscriptionTransition(
  from: SubscriptionStatus,
  to: SubscriptionStatus
): void {
  if (!canTransitionSubscription(from, to)) {
    throw new Error(`Invalid subscription transition: ${from} -> ${to}`);
  }
}

/**
 * Inbound webhooks (Meta messages, payment confirmations) remain accepted
 * during `past_due` grace period so customer data is NEVER silently lost.
 */
export function allowsInboundIngestion(status: SubscriptionStatus): boolean {
  return status !== 'cancelled';
}

/**
 * Outbound campaigns, new bookings, and new metered mutations require active,
 * trialing, or past_due (grace window) status.
 */
export function checkEntitlement(input: {
  subscriptionStatus: SubscriptionStatus;
  featureEnabled: boolean;
  limit: number | null;
  used: number;
  delta?: number;
}): EntitlementDecision {
  const { subscriptionStatus, featureEnabled, limit, used, delta = 1 } = input;
  if (subscriptionStatus === 'cancelled') {
    return { allowed: false, reason: 'subscription_cancelled' };
  }
  if (subscriptionStatus === 'suspended') {
    return { allowed: false, reason: 'subscription_suspended' };
  }
  if (!featureEnabled) {
    return { allowed: false, reason: 'feature_disabled' };
  }
  if (limit !== null && used + delta > limit) {
    return { allowed: false, reason: 'quota_exceeded', limit, used };
  }
  return { allowed: true, limit, used };
}

export interface PassThroughDisclosure {
  id: string;
  label: string;
  detail: string;
}

/** Mandatory separate third-party pass-through disclosures (NOT BizVoxa add-ons!). */
export const PASS_THROUGH_DISCLOSURES: readonly PassThroughDisclosure[] = [
  {
    id: 'meta-whatsapp',
    label: 'Meta WhatsApp messaging fees',
    detail:
      'Charged directly by Meta to your own WhatsApp Business Account according to Meta’s rate card.',
  },
  {
    id: 'ai-provider',
    label: 'AI model usage (BYOK)',
    detail:
      'Billed directly by your chosen AI provider (Gemini, OpenAI, Anthropic, or compatible endpoint) using your API key.',
  },
  {
    id: 'payment-gateway',
    label: 'Payment gateway processing fees',
    detail:
      'Charged directly by your connected gateway (e.g., Razorpay, Cashfree, or PayU) under your merchant agreement.',
  },
  {
    id: 'optional-third-party',
    label: 'Domains & optional third-party tools',
    detail:
      'Custom domains, SMS/email provider overages, or paid external SaaS accounts remain billed by each provider.',
  },
] as const;

export function formatAdminPricePlaceholder(
  amountMinor: number | null,
  currency: string,
  interval: 'month' | 'year',
  isCustomQuote: boolean
): string {
  if (isCustomQuote) return 'Custom quote';
  if (amountMinor === null) {
    return interval === 'year'
      ? 'Admin-set annual price pending'
      : 'Admin-set monthly price pending';
  }
  return `${new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency,
    maximumFractionDigits: 0,
  }).format(amountMinor / 100)}/${interval}`;
}
