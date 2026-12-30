import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const BOOKING_ID = '11111111-1111-4111-8111-111111111111';
const TENANT_ID = '22222222-2222-4222-8222-222222222222';
let currentStatus = 'hold';
let insertedEvent: Record<string, unknown> | null = null;

vi.mock('@/lib/tenancy/context', () => ({
  requirePermission: vi.fn(async () => ({
    tenantId: TENANT_ID,
    userId: '33333333-3333-4333-8333-333333333333',
    role: 'booking_desk',
  })),
}));

vi.mock('@/lib/supabase/service', () => ({
  createServiceClient: vi.fn(() => ({
    from: (table: string) => {
      if (table === 'bookings') {
        return {
          select: () => ({
            eq: () => ({
              eq: () => ({
                maybeSingle: async () => ({
                  data: { id: BOOKING_ID, tenant_id: TENANT_ID, status: currentStatus },
                  error: null,
                }),
              }),
            }),
          }),
          update: (patch: Record<string, unknown>) => ({
            eq: () => ({
              eq: () => ({
                select: () => ({
                  single: async () => ({
                    data: { id: BOOKING_ID, status: patch.status, updated_at: patch.updated_at },
                    error: null,
                  }),
                }),
              }),
            }),
          }),
        };
      }
      if (table === 'booking_events') {
        return {
          insert: async (row: Record<string, unknown>) => {
            insertedEvent = row;
            return { error: null };
          },
        };
      }
      throw new Error(`Unexpected table: ${table}`);
    },
  })),
}));

const { POST } = await import('./route');

describe('POST /api/v1/bookings/[id]/transition', () => {
  beforeEach(() => {
    currentStatus = 'hold';
    insertedEvent = null;
  });

  it('transitions hold -> confirmed and writes an immutable booking_events row', async () => {
    const res = await POST(
      new NextRequest(`https://app.test/api/v1/bookings/${BOOKING_ID}/transition`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ toStatus: 'confirmed', reason: 'Verified deposit' }),
      }),
      { params: Promise.resolve({ id: BOOKING_ID }) }
    );
    expect(res.status).toBe(200);
    expect(insertedEvent?.from_status).toBe('hold');
    expect(insertedEvent?.to_status).toBe('confirmed');
  });

  it('rejects illegal terminal transition expired -> confirmed with 409', async () => {
    currentStatus = 'expired';
    const res = await POST(
      new NextRequest(`https://app.test/api/v1/bookings/${BOOKING_ID}/transition`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ toStatus: 'confirmed' }),
      }),
      { params: Promise.resolve({ id: BOOKING_ID }) }
    );
    expect(res.status).toBe(409);
    expect(insertedEvent).toBeNull();
  });
});
