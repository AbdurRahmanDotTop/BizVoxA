import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const TENANT_ID = '22222222-2222-4222-8222-222222222222';
let mockVariants: Array<Record<string, unknown>> = [];

vi.mock('@/lib/tenancy/context', () => ({
  requirePermission: vi.fn(async () => ({
    tenantId: TENANT_ID,
    userId: '33333333-3333-4333-8333-333333333333',
    role: 'tenant_admin',
  })),
}));

vi.mock('@/lib/supabase/server', () => ({
  createClient: vi.fn(async () => ({
    from: () => ({
      select: () => ({
        eq: () => ({
          in: async () => ({ data: mockVariants, error: null }),
        }),
      }),
    }),
  })),
}));

const { POST } = await import('./route');

function makeRequest(body: unknown) {
  return new NextRequest('https://app.test/api/v1/orders', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

describe('POST /api/v1/orders', () => {
  beforeEach(() => {
    mockVariants = [
      {
        sku: 'SKU-CONSULT',
        title: 'Onboarding Package',
        price_minor: 500000, // INR 5000.00
        track_inventory: true,
        stock_qty: 3,
        is_active: true,
      },
    ];
  });

  it('returns 409 when client claims a spoofed price differing from catalog', async () => {
    const res = await POST(
      makeRequest({
        items: [{ sku: 'SKU-CONSULT', quantity: 2, clientClaimedPriceMinor: 100 }],
      })
    );

    expect(res.status).toBe(409);
    const json = (await res.json()) as { error: string; updatedSubtotalMinor: number };
    expect(json.error).toMatch(/price changed/i);
    expect(json.updatedSubtotalMinor).toBe(1000000);
  });

  it('returns 409 when requested quantity exceeds available inventory', async () => {
    const res = await POST(
      makeRequest({
        items: [{ sku: 'SKU-CONSULT', quantity: 5, clientClaimedPriceMinor: 500000 }],
      })
    );

    expect(res.status).toBe(409);
    const json = (await res.json()) as { issues: string[] };
    expect(json.issues.length).toBeGreaterThan(0);
  });

  it('returns 201 with server-recomputed subtotal when SKU, stock, and price match', async () => {
    const res = await POST(
      makeRequest({
        items: [{ sku: 'SKU-CONSULT', quantity: 2, clientClaimedPriceMinor: 500000 }],
      })
    );

    expect(res.status).toBe(201);
    const json = (await res.json()) as { data: { ok: boolean; subtotalMinor: number; priceChanged: boolean } };
    expect(json.data.ok).toBe(true);
    expect(json.data.priceChanged).toBe(false);
    expect(json.data.subtotalMinor).toBe(1000000);
  });
});
