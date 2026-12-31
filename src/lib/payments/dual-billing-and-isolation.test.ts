import crypto from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const mockTenantCtx = {
  userId: '11111111-1111-4111-8111-111111111111',
  tenantId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  workspaceId: null,
  legacyAccountId: null,
  role: 'owner' as const,
  isDemoMode: false,
};

const mockDeleteFilter = vi.fn();
const mockPlatformInsert = vi.fn();
const mockTenantWebhookInsert = vi.fn();

vi.mock('@/lib/tenancy/context', () => ({
  requirePermission: vi.fn(async () => mockTenantCtx),
}));

vi.mock('@/lib/auth/platform', () => ({
  requirePlatformRole: vi.fn(async () => ({ userId: '99999999-9999-4999-8999-999999999999', role: 'super_admin' })),
}));

vi.mock('@/lib/supabase/service', () => ({
  createServiceClient: () => ({
    from: (table: string) => {
      if (table === 'payment_provider_connections') {
        return {
          select: () => ({
            eq: () => ({
              eq: () => ({
                maybeSingle: async () => ({ data: null, error: null }),
              }),
            }),
          }),
          delete: () => ({
            eq: (col1: string, val1: string) => ({
              eq: (col2: string, val2: string) => {
                mockDeleteFilter(col1, val1, col2, val2);
                return {
                  select: () => ({
                    maybeSingle: async () => ({ data: null, error: null }), // Cross-tenant delete yields 0 rows!
                  }),
                };
              },
            }),
          }),
        };
      }
      if (table === 'platform_payment_provider_connections') {
        return {
          select: () => ({
            eq: () => ({
              eq: () => ({
                maybeSingle: async () => ({ data: null, error: null }),
              }),
            }),
          }),
        };
      }
      if (table === 'platform_webhook_events') {
        return { insert: mockPlatformInsert.mockResolvedValue({ error: null }) };
      }
      if (table === 'payment_webhook_events') {
        return { insert: mockTenantWebhookInsert.mockResolvedValue({ error: null }) };
      }
      if (table === 'plan_prices') {
        return {
          select: () => ({
            eq: async () => ({ data: [], error: null }),
          }),
        };
      }
      if (table === 'plan_features' || table === 'feature_flags') {
        return {
          select: async () => ({ data: [], error: null }),
        };
      }
      if (table === 'currencies') {
        return {
          select: () => ({
            order: () => ({
              order: async () => ({ data: [], error: null }),
            }),
          }),
        };
      }
      if (table === 'platform_settings') {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({ data: null, error: null }),
            }),
          }),
        };
      }
      if (table === 'plans') {
        return {
          select: () => ({
            eq: () => ({
              eq: () => ({
                order: async () => ({
                  data: [
                    {
                      id: 'plan-starter-1',
                      code: 'starter',
                      name: 'Starter',
                      description: 'Live Starter Plan',
                      monthly_price_minor: 99900,
                      annual_price_minor: 999000,
                      currency: 'INR',
                      is_custom_quote: false,
                      is_public: true,
                      is_active: true,
                      sort_order: 1,
                    },
                  ],
                  error: null,
                }),
              }),
            }),
          }),
        };
      }
      return { insert: vi.fn(async () => ({ error: null })) };
    },
  }),
}));

import { DELETE as deleteTenantGateway } from '@/app/api/v1/payments/connections/route';
import { POST as tenantWebhookPost } from '@/app/api/webhooks/payments/[provider]/[connectionId]/route';
import { POST as platformWebhookPost } from '@/app/api/webhooks/platform-payments/[provider]/[connectionId]/route';
import { POST as createPlatformGateway } from '@/app/api/admin/platform-gateways/route';
import { getLivePublicPricingPayload } from '@/lib/cms/live-pricing';

function stripeSigHeader(rawBody: string, secret: string, ts = Math.floor(Date.now() / 1000)) {
  const sig = crypto.createHmac('sha256', secret).update(`${ts}.${rawBody}`, 'utf8').digest('hex');
  return `t=${ts},v1=${sig}`;
}

describe('Dual Pricing & 7-Gateway Isolation Guarantees', () => {
  const savedEnv = { ...process.env };

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://unit-test.supabase.co';
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-role-key';
    process.env.PAYMENT_WEBHOOK_SECRET_STRIPE = 'whsec_tenant_secret';
    process.env.PLATFORM_WEBHOOK_SECRET_STRIPE = 'whsec_platform_secret';
  });

  afterEach(() => {
    process.env = { ...savedEnv };
  });

  it('scopes tenant gateway DELETE strictly to ctx.tenantId (cross-tenant delete returns 404)', async () => {
    const tenantBGatewayId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    const req = new NextRequest(`http://localhost/api/v1/payments/connections?id=${tenantBGatewayId}`, {
      method: 'DELETE',
    });
    const res = await deleteTenantGateway(req);
    expect(res.status).toBe(404);
    expect(mockDeleteFilter).toHaveBeenCalledWith('id', tenantBGatewayId, 'tenant_id', mockTenantCtx.tenantId);
  });

  it('rejects offline methods (bank_transfer, cash) on both tenant and platform webhooks', async () => {
    for (const provider of ['bank_transfer', 'cash']) {
      const req = new NextRequest(`http://localhost/api/webhooks/payments/${provider}/c1`, {
        method: 'POST',
        body: '{}',
      });
      expect((await tenantWebhookPost(req, { params: Promise.resolve({ provider, connectionId: 'c1' }) })).status).toBe(400);
      expect((await platformWebhookPost(req, { params: Promise.resolve({ provider, connectionId: 'c1' }) })).status).toBe(400);
    }
  });

  it('keeps tenant and platform Stripe webhook secrets completely independent and rejects replays', async () => {
    const body = '{"id":"evt_live_1","type":"checkout.session.completed"}';

    // Valid tenant secret MUST FAIL against platform webhook!
    const crossReq = new NextRequest('http://localhost/api/webhooks/platform-payments/stripe/test-conn', {
      method: 'POST',
      headers: { 'stripe-signature': stripeSigHeader(body, 'whsec_tenant_secret') },
      body,
    });
    expect((await platformWebhookPost(crossReq, { params: Promise.resolve({ provider: 'stripe', connectionId: 'test-conn' }) })).status).toBe(401);

    // Valid platform secret SUCCEEDS on platform webhook
    const okPlatReq = new NextRequest('http://localhost/api/webhooks/platform-payments/stripe/test-conn', {
      method: 'POST',
      headers: { 'stripe-signature': stripeSigHeader(body, 'whsec_platform_secret') },
      body,
    });
    const okPlatRes = await platformWebhookPost(okPlatReq, { params: Promise.resolve({ provider: 'stripe', connectionId: 'test-conn' }) });
    expect(okPlatRes.status).toBe(200);
    expect((await okPlatRes.json()).scope).toBe('platform');
    expect(mockPlatformInsert).toHaveBeenCalledTimes(1);

    // Valid tenant secret SUCCEEDS on tenant webhook
    const okTenantReq = new NextRequest('http://localhost/api/webhooks/payments/stripe/test-conn', {
      method: 'POST',
      headers: { 'stripe-signature': stripeSigHeader(body, 'whsec_tenant_secret') },
      body,
    });
    const okTenantRes = await tenantWebhookPost(okTenantReq, { params: Promise.resolve({ provider: 'stripe', connectionId: 'test-conn' }) });
    expect(okTenantRes.status).toBe(200);
    expect((await okTenantRes.json()).scope).toBe('tenant');

    // Expired timestamp replay (>300s) MUST FAIL closed with 401
    const oldTs = Math.floor(Date.now() / 1000) - 900;
    const replayReq = new NextRequest('http://localhost/api/webhooks/payments/stripe/test-conn', {
      method: 'POST',
      headers: { 'stripe-signature': stripeSigHeader(body, 'whsec_tenant_secret', oldTs) },
      body,
    });
    expect((await tenantWebhookPost(replayReq, { params: Promise.resolve({ provider: 'stripe', connectionId: 'test-conn' }) })).status).toBe(401);
  });

  it('rejects live Stripe secret key (sk_live_) in sandbox mode on platform gateways API', async () => {
    const req = new NextRequest('http://localhost/api/admin/platform-gateways', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        provider: 'stripe',
        environment: 'sandbox',
        displayLabel: 'Bad Stripe',
        keyId: 'pk_test_123',
        keySecret: 'sk_live_SHOULD_FAIL',
        webhookSecret: 'whsec_123',
      }),
    });
    expect((await createPlatformGateway(req)).status).toBe(400);
  });

  it('merges live DB public.plans pricing over static DEFAULT_CMS_PLANS cleanly', async () => {
    const payload = await getLivePublicPricingPayload();
    expect(payload.source).toBe('database');
    expect(payload.hasLivePricing).toBe(true);
    expect(payload.plans[0].monthlyLabel).toContain('999');
    expect(payload.plans[0].monthlyLabel).toContain('₹');
    expect(payload.plans[0].annualLabel).toContain('9,990');
    expect(payload.plans[0].annualLabel).toContain('₹');
  });
});
