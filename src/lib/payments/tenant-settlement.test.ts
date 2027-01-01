import { describe, expect, it, vi } from 'vitest';
import { reconcileAndSettleTenantIntent } from './tenant-settlement';
import type { DecryptedConnectionRow } from './checkout-engine';
import { encrypt } from '@/lib/whatsapp/encryption';

process.env.ENCRYPTION_KEY = process.env.ENCRYPTION_KEY || Buffer.alloc(32, 7).toString('hex');

function makeMockAdmin(existingIntentStatus = 'created') {
  const updates: Array<{ table: string; patch: Record<string, unknown> }> = [];
  const inserts: Array<{ table: string; row: Record<string, unknown> }> = [];

  const admin = {
    from(table: string) {
      return {
        select() {
          const sChain = {
            eq: () => sChain,
            maybeSingle: async () => ({ data: null, error: null }),
            single: async () => ({ data: null, error: null }),
          };
          return sChain;
        },
        upsert(row: Record<string, unknown>) {
          inserts.push({ table, row });
          return Promise.resolve({ error: null });
        },
        update(patch: Record<string, unknown>) {
          updates.push({ table, patch });
          const chain = {
            eq: () => chain,
            not: () => chain,
            in: () => chain,
            select: () => ({ maybeSingle: async () => ({ data: existingIntentStatus === 'created' ? { id: 'intent-1' } : null }) }),
            then: (resolve: (v: { error: null }) => void) => Promise.resolve({ error: null }).then(resolve),
          };
          return chain;
        },
        insert(row: Record<string, unknown>) {
          inserts.push({ table, row });
          return Promise.resolve({ error: null });
        },
      };
    },
  };
  return { admin: admin as unknown as Parameters<typeof reconcileAndSettleTenantIntent>[0]['admin'], updates, inserts };
}

describe('reconcileAndSettleTenantIntent', () => {
  const stripeConn: DecryptedConnectionRow = {
    id: 'conn-1',
    provider: 'stripe',
    environment: 'sandbox',
    display_label: 'Tenant Stripe Test',
    key_id_enc: encrypt('pk_test_123'),
    key_secret_enc: encrypt('sk_test_123'),
    webhook_secret_enc: encrypt('whsec_123'),
    public_config: {},
    is_active: true,
  };

  it('never auto-settles offline_awaiting_verification intents', async () => {
    const { admin, updates } = makeMockAdmin('offline_awaiting_verification');
    const res = await reconcileAndSettleTenantIntent({
      admin,
      intent: {
        id: 'intent-off',
        tenant_id: 't1',
        connection_id: null,
        purpose_type: 'manual',
        purpose_id: null,
        amount_minor: 50000,
        currency: 'INR',
        status: 'offline_awaiting_verification',
        provider_reference_id: null,
      },
    });
    expect(res.outcome).toBe('manual_only');
    expect(res.settled).toBe(false);
    expect(updates).toHaveLength(0);
  });

  it('marks matching verified Stripe session paid and confirms linked booking', async () => {
    const { admin, updates, inserts } = makeMockAdmin('created');
    const mockFetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ id: 'cs_test_1', payment_status: 'paid', amount_total: 120000, currency: 'inr' }), { status: 200 })
    );
    const res = await reconcileAndSettleTenantIntent({
      admin,
      conn: stripeConn,
      fetchImpl: mockFetch as unknown as typeof fetch,
      intent: {
        id: 'intent-1',
        tenant_id: 't1',
        connection_id: 'conn-1',
        purpose_type: 'booking',
        purpose_id: 'bk-1',
        amount_minor: 120000,
        currency: 'INR',
        status: 'created',
        provider_reference_id: 'cs_test_1',
      },
    });
    expect(res.outcome).toBe('matched');
    expect(res.settled).toBe(true);
    expect(updates.some((u) => u.table === 'payment_intents' && u.patch.status === 'paid')).toBe(true);
    expect(updates.some((u) => u.table === 'bookings' && u.patch.status === 'confirmed')).toBe(true);
    expect(inserts.some((i) => i.table === 'payment_transactions' && i.row.kind === 'capture' && i.row.verified_server_side === true)).toBe(true);
  });

  it('marks disputed on amount mismatch and never confirms linked order', async () => {
    const { admin, updates } = makeMockAdmin('created');
    const mockFetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ id: 'cs_test_2', payment_status: 'paid', amount_total: 1000, currency: 'inr' }), { status: 200 })
    );
    const res = await reconcileAndSettleTenantIntent({
      admin,
      conn: stripeConn,
      fetchImpl: mockFetch as unknown as typeof fetch,
      intent: {
        id: 'intent-2',
        tenant_id: 't1',
        connection_id: 'conn-1',
        purpose_type: 'order',
        purpose_id: 'ord-1',
        amount_minor: 50000,
        currency: 'INR',
        status: 'created',
        provider_reference_id: 'cs_test_2',
      },
    });
    expect(res.outcome).toBe('disputed');
    expect(res.settled).toBe(false);
    expect(updates.some((u) => u.table === 'payment_intents' && u.patch.status === 'disputed')).toBe(true);
    expect(updates.some((u) => u.table === 'orders')).toBe(false);
  });
});
