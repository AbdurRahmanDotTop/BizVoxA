import { describe, expect, it } from 'vitest';
import {
  TENANT_ROLES,
  hasPermission,
  isPlatformRole,
  mapLegacyAccountRole,
} from '@/lib/rbac/permissions';
import {
  allowsInboundIngestion,
  canTransitionSubscription,
  checkEntitlement,
  formatAdminPricePlaceholder,
} from '@/lib/billing/entitlements';
import { redactString, redactUnknown } from '@/lib/observability/redact-logger';
import { BIZVOXA_BUSINESS, getPublicPricingPayload } from '@/lib/cms/catalog';

describe('Phase 1: RBAC matrix', () => {
  it('defines all 9 tenant roles and maps legacy roles', () => {
    expect(TENANT_ROLES).toHaveLength(9);
    expect(mapLegacyAccountRole('owner')).toBe('owner');
    expect(mapLegacyAccountRole('viewer')).toBe('analyst_viewer');
    expect(isPlatformRole('super_admin')).toBe(true);
    expect(isPlatformRole('fake_role')).toBe(false);
  });

  it('denies sensitive actions to lower-privilege roles', () => {
    expect(hasPermission('owner', 'payments:refund')).toBe(true);
    expect(hasPermission('finance', 'payments:verify_offline')).toBe(true);
    expect(hasPermission('finance', 'inbox:reply')).toBe(false);
    expect(hasPermission('agent', 'payments:verify_offline')).toBe(false);
    expect(hasPermission('developer', 'api_keys:manage')).toBe(true);
    expect(hasPermission('analyst_viewer', 'contacts:write')).toBe(false);
  });
});

describe('Phase 1: entitlements & subscription lifecycle', () => {
  it('enforces subscription state transitions and grace-period inbound ingestion', () => {
    expect(canTransitionSubscription('active', 'past_due')).toBe(true);
    expect(canTransitionSubscription('past_due', 'suspended')).toBe(true);
    expect(canTransitionSubscription('cancelled', 'past_due')).toBe(false);
    expect(allowsInboundIngestion('past_due')).toBe(true);
    expect(allowsInboundIngestion('cancelled')).toBe(false);
  });

  it('blocks suspended/cancelled/disabled/over-quota mutations atomically', () => {
    expect(
      checkEntitlement({ subscriptionStatus: 'active', featureEnabled: true, limit: 2, used: 1, delta: 1 }).allowed
    ).toBe(true);
    expect(
      checkEntitlement({ subscriptionStatus: 'active', featureEnabled: true, limit: 2, used: 2, delta: 1 })
    ).toMatchObject({ allowed: false, reason: 'quota_exceeded' });
    expect(
      checkEntitlement({ subscriptionStatus: 'suspended', featureEnabled: true, limit: null, used: 0 }).reason
    ).toBe('subscription_suspended');
  });

  it('never fabricates unapproved rupee amounts', () => {
    expect(formatAdminPricePlaceholder(null, 'INR', 'month', false)).toContain('pending');
    expect(formatAdminPricePlaceholder(null, 'INR', 'month', true)).toBe('Custom quote');
  });
});

describe('Phase 1: PII & secret redaction', () => {
  it('redacts tokens, signatures, passwords, and bearer headers', () => {
    const clean = redactUnknown({
      authorization: 'Bearer eyJhbGciOiJIUzI1NiJ9.abc.def',
      access_token: 'EAAGm0PX4ZCps...',
      webhook_secret: 'whsec_1234',
      note: 'prefix Bearer secret_token_xyz suffix sbp_1234567890abcdef',
    }) as Record<string, string>;
    expect(clean.authorization).toBe('[REDACTED]');
    expect(clean.access_token).toBe('[REDACTED]');
    expect(clean.webhook_secret).toBe('[REDACTED]');
    expect(clean.note).not.toContain('secret_token_xyz');
    expect(clean.note).not.toContain('1234567890abcdef');
    expect(redactString('a'.repeat(64))).toBe('[REDACTED_HEX]');
  });
});

describe('Phase 1: CMS catalog honesty guards', () => {
  it('exposes exact business identity, all 5 plans, 18 services, 16 FAQs, zero unlimited/fake prices', () => {
    const p = getPublicPricingPayload();
    expect(p.business.supportEmail).toBe(BIZVOXA_BUSINESS.supportEmail);
    expect(p.business.address).toContain('421605');
    expect(p.plans).toHaveLength(5);
    expect(p.services).toHaveLength(18);
    expect(p.faqs).toHaveLength(16);
    for (const plan of p.plans) {
      expect(plan.monthlyPriceMinor).toBeNull();
      expect(plan.quotas.join(' ').toLowerCase()).not.toContain('unlimited');
    }
  });
});
