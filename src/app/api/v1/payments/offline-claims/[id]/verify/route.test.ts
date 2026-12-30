import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const RECORD_ID = '11111111-1111-4111-8111-111111111111';
const INTENT_ID = '22222222-2222-4222-8222-222222222222';
const TENANT_ID = '33333333-3333-4333-8333-333333333333';
let mockRecord: Record<string, unknown> | null = null;
let updatedIntent: Record<string, unknown> | null = null;
let insertedAudit: Record<string, unknown> | null = null;

vi.mock('@/lib/tenancy/context', () => ({
  requirePermission: vi.fn(async () => ({
    tenantId: TENANT_ID,
    userId: '44444444-4444-4444-8444-444444444444',
    role: 'finance',
  })),
}));

vi.mock('@/lib/supabase/service', () => ({
  createServiceClient: vi.fn(() => ({
    from: (table: string) => {
      if (table === 'offline_payment_records') {
        return {
          select: () => ({
            eq: () => ({
              eq: () => ({
                maybeSingle: async () => ({ data: mockRecord, error: null }),
              }),
            }),
          }),
          update: () => ({ eq: () => ({ eq: async () => ({ error: null }) }) }),
        };
      }
      if (table === 'payment_intents') {
        return {
          update: (patch: Record<string, unknown>) => {
            updatedIntent = patch;
            return { eq: () => ({ eq: async () => ({ error: null }) }) };
          },
        };
      }
      if (table === 'audit_logs') {
        return {
          insert: async (row: Record<string, unknown>) => {
            insertedAudit = row;
            return { error: null };
          },
        };
      }
      throw new Error(`Unexpected table: ${table}`);
    },
  })),
}));

const { POST } = await import('./route');

describe('POST /api/v1/payments/offline-claims/[id]/verify', () => {
  beforeEach(() => {
    updatedIntent = null;
    insertedAudit = null;
    mockRecord = {
      id: RECORD_ID,
      intent_id: INTENT_ID,
      tenant_id: TENANT_ID,
      claimed_amount_minor: 50000,
      status: 'offline_awaiting_verification',
    };
  });

  it('approves matching offline amount, updates payment_intent, and appends audit log', async () => {
    const res = await POST(
      new NextRequest(`https://app.test/api/v1/payments/offline-claims/${RECORD_ID}/verify`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          decision: 'approve',
          receivedAmountMinor: 50000,
          referenceNote: 'Verified cash receipt #102',
        }),
      }),
      { params: Promise.resolve({ id: RECORD_ID }) }
    );
    expect(res.status).toBe(200);
    expect(updatedIntent?.status).toBe('offline_verified');
    expect(updatedIntent?.amount_paid_minor).toBe(50000);
    expect(insertedAudit?.action).toBe('payment.offline_verified');
  });

  it('rejects mismatched approval amount with 409', async () => {
    const res = await POST(
      new NextRequest(`https://app.test/api/v1/payments/offline-claims/${RECORD_ID}/verify`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          decision: 'approve',
          receivedAmountMinor: 49900,
          referenceNote: 'Short payment',
        }),
      }),
      { params: Promise.resolve({ id: RECORD_ID }) }
    );
    expect(res.status).toBe(409);
    expect(updatedIntent).toBeNull();
  });

  it('rejects already-reviewed offline records with 409', async () => {
    mockRecord = { ...mockRecord!, status: 'offline_verified' };
    const res = await POST(
      new NextRequest(`https://app.test/api/v1/payments/offline-claims/${RECORD_ID}/verify`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          decision: 'approve',
          receivedAmountMinor: 50000,
          referenceNote: 'Duplicate attempt',
        }),
      }),
      { params: Promise.resolve({ id: RECORD_ID }) }
    );
    expect(res.status).toBe(409);
    expect(insertedAudit).toBeNull();
  });
});
