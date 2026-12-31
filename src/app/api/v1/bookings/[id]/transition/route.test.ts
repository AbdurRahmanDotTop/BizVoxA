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

vi.mock('@/lib/booking/google-calendar', () => ({
  syncBookingToGoogleCalendar: vi.fn(async () => ({ status: 'not_connected' })),
}));

vi.mock('@/lib/booking/notifications', () => ({
  sendBookingNotifications: vi.fn(async () => ({ email: 'dry_run', whatsapp: 'skipped_not_connected' })),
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
                  data: {
                    id: BOOKING_ID,
                    tenant_id: TENANT_ID,
                    service_id: '44444444-4444-4444-8444-444444444444',
                    resource_id: null,
                    staff_id: null,
                    customer_name: 'Test Customer',
                    customer_phone_e164: '+919876543210',
                    customer_email: 'test@example.com',
                    starts_at: '2027-01-10T10:00:00.000Z',
                    ends_at: '2027-01-10T10:30:00.000Z',
                    tenant_timezone: 'Asia/Kolkata',
                    price_minor: 50000,
                    currency: 'INR',
                    status: currentStatus,
                    external_calendar_event_id: null,
                  },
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
      if (table === 'booking_services') {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({ data: { name: 'Consult', booking_kind: 'appointment', meeting_type: 'in_person' }, error: null }),
            }),
          }),
        };
      }
      if (table === 'tenants') {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({ data: { name: 'Test Clinic' }, error: null }),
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
