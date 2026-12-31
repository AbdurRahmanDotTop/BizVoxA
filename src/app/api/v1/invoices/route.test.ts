import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const TENANT_ID = '22222222-2222-4222-8222-222222222222';
let lastInvoice: Record<string, unknown> | null = null;

vi.mock('@/lib/tenancy/context', () => ({
  requirePermission: vi.fn(async () => ({
    tenantId: TENANT_ID,
    userId: '33333333-3333-4333-8333-333333333333',
    role: 'finance',
  })),
}));

vi.mock('@/lib/billing/feature-access', () => ({
  requireFeature: vi.fn(async () => TENANT_ID),
}));

vi.mock('@/lib/supabase/service', () => ({
  createServiceClient: vi.fn(() => ({
    from: (table: string) => {
      if (table === 'invoice_sequences') {
        return {
          select: () => ({
            eq: () => ({
              eq: () => ({
                maybeSingle: async () => ({ data: { last_number: 4 }, error: null }),
              }),
            }),
          }),
          upsert: async () => ({ error: null }),
        };
      }
      if (table === 'invoices') {
        return {
          insert: (row: Record<string, unknown>) => {
            lastInvoice = row;
            return {
              select: () => ({
                single: async () => ({
                  data: { id: '77777777-7777-4777-8777-777777777777', ...row, issued_at: '2026-12-30T17:00:00.000Z' },
                  error: null,
                }),
              }),
            };
          },
        };
      }
      throw new Error(`Unexpected table: ${table}`);
    },
  })),
}));

const { POST } = await import('./route');

describe('POST /api/v1/invoices', () => {
  beforeEach(() => {
    lastInvoice = null;
  });

  it('splits intra-state MH -> MH GST equally into CGST and SGST with sequential FY number', async () => {
    const res = await POST(
      new NextRequest('https://app.test/api/v1/invoices', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          customerName: 'Apex Clinic',
          subtotalMinor: 100000,
          taxRateBps: 1800,
          sellerStateCode: 'MH',
          placeOfSupplyStateCode: 'MH',
          isGstInvoice: true,
        }),
      })
    );
    expect(res.status).toBe(201);
    expect(lastInvoice?.invoice_number).toMatch(/^BVX\/\d{4}-\d{2}\/00005$/);
    expect(lastInvoice?.cgst_minor).toBe(9000);
    expect(lastInvoice?.sgst_minor).toBe(9000);
    expect(lastInvoice?.igst_minor).toBe(0);
    expect(lastInvoice?.total_minor).toBe(118000);
  });

  it('applies IGST for inter-state MH -> KA supply', async () => {
    const res = await POST(
      new NextRequest('https://app.test/api/v1/invoices', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          customerName: 'Bangalore Studio',
          subtotalMinor: 100000,
          taxRateBps: 1800,
          sellerStateCode: 'MH',
          placeOfSupplyStateCode: 'KA',
          isGstInvoice: true,
        }),
      })
    );
    expect(res.status).toBe(201);
    expect(lastInvoice?.cgst_minor).toBe(0);
    expect(lastInvoice?.sgst_minor).toBe(0);
    expect(lastInvoice?.igst_minor).toBe(18000);
    expect(lastInvoice?.total_minor).toBe(118000);
  });
});
