import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const TENANT_ID = '22222222-2222-4222-8222-222222222222';
let mockVariants: Array<Record<string, unknown>> = [];
let insertedOrder: Record<string, unknown> | null = null;
let insertedItems: Array<Record<string, unknown>> = [];
let rpcReserveOk = true;

vi.mock('@/lib/tenancy/context', () => ({
  requirePermission: vi.fn(async () => ({
    tenantId: TENANT_ID,
    userId: '33333333-3333-4333-8333-333333333333',
    role: 'tenant_admin',
  })),
}));

vi.mock('@/lib/billing/feature-access', () => ({
  requireFeature: vi.fn(async () => TENANT_ID),
}));

vi.mock('@/lib/supabase/server', () => ({
  createClient: vi.fn(async () => ({
    from: () => ({
      select: () => ({
        eq: () => ({
          order: () => ({ limit: async () => ({ data: [], error: null }) }),
        }),
      }),
    }),
  })),
}));

vi.mock('@/lib/supabase/service', () => ({
  createServiceClient: vi.fn(() => ({
    rpc: vi.fn(async (name: string) => {
      if (name === 'reserve_order_inventory') return { data: rpcReserveOk, error: null };
      if (name === 'release_order_inventory') return { data: 1, error: null };
      return { data: null, error: null };
    }),
    from: (table: string) => {
      if (table === 'product_variants') {
        return {
          select: () => ({
            eq: () => ({
              in: async () => ({ data: mockVariants, error: null }),
            }),
          }),
        };
      }
      if (table === 'tenant_settings') {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({ data: { commerce_config: {}, currency: 'INR' }, error: null }),
            }),
          }),
        };
      }
      if (table === 'orders') {
        return {
          insert: (payload: Record<string, unknown>) => {
            insertedOrder = payload;
            return {
              select: () => ({
                single: async () => ({
                  data: {
                    id: '55555555-5555-4555-8555-555555555555',
                    ...payload,
                    created_at: '2026-12-30T17:00:00.000Z',
                  },
                  error: null,
                }),
              }),
            };
          },
          delete: () => ({ eq: () => ({ eq: async () => ({ error: null }) }) }),
        };
      }
      if (table === 'order_items') {
        return {
          insert: async (rows: Array<Record<string, unknown>>) => {
            insertedItems = rows;
            return { error: null };
          },
        };
      }
      if (table === 'order_events') {
        return { insert: async () => ({ error: null }) };
      }
      throw new Error(`Unexpected table: ${table}`);
    },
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
    insertedOrder = null;
    insertedItems = [];
    rpcReserveOk = true;
    mockVariants = [
      {
        id: '66666666-6666-4666-8666-666666666666',
        product_id: '77777777-7777-4777-8777-777777777777',
        sku: 'SKU-CONSULT',
        title: 'Onboarding Package',
        price_minor: 500000, // INR 5000.00
        currency: 'INR',
        track_inventory: true,
        stock_qty: 3,
        is_active: true,
        products: {
          id: '77777777-7777-4777-8777-777777777777',
          name: 'Consultation',
          item_type: 'physical',
          fulfillment_mode: 'delivery',
          payment_mode: 'online_full',
          deposit_value: 0,
          is_active: true,
        },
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
    expect(insertedOrder).toBeNull();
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
    expect(insertedOrder).toBeNull();
    const json = (await res.json()) as { issues: string[] };
    expect(json.issues.length).toBeGreaterThan(0);
  });

  it('persists order and immutable order_items snapshots when SKU, stock, and price match', async () => {
    const res = await POST(
      makeRequest({
        items: [{ sku: 'SKU-CONSULT', quantity: 2, clientClaimedPriceMinor: 500000 }],
      })
    );

    expect(res.status).toBe(201);
    expect(insertedOrder?.subtotal_minor).toBe(1000000);
    expect(insertedOrder?.tenant_id).toBe(TENANT_ID);
    expect(insertedItems).toHaveLength(1);
    expect(insertedItems[0]?.unit_price_minor_snapshot).toBe(500000);
    expect(insertedItems[0]?.line_total_minor).toBe(1000000);
  });

  it('rolls back order cleanly if atomic stock reservation RPC loses a concurrency race', async () => {
    rpcReserveOk = false;
    const res = await POST(
      makeRequest({
        items: [{ sku: 'SKU-CONSULT', quantity: 1, clientClaimedPriceMinor: 500000 }],
      })
    );
    expect(res.status).toBe(409);
  });
});
