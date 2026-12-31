import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const SERVICE_ID = '11111111-1111-4111-8111-111111111111';
const TENANT_ID = '22222222-2222-4222-8222-222222222222';

let mockServiceRow: Record<string, unknown> | null = null;
let mockInsertResult: { data: Record<string, unknown> | null; error: { code?: string; message?: string } | null } = {
  data: null,
  error: null,
};
let lastInsertedPayload: Record<string, unknown> | null = null;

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

vi.mock('@/lib/booking/server-load', () => ({
  loadBookingAvailabilityContext: vi.fn(async () => ({
    timeZone: 'Asia/Kolkata',
    rules: [],
    exceptions: [],
    allResources: [],
    allStaff: [],
    candidateResources: [],
    candidateStaff: [],
    activeBookings: [],
    externalBusyIntervals: [],
  })),
}));

vi.mock('@/lib/booking/contact-sync', () => ({
  syncBookingContact: vi.fn(async () => ({ synced: true, contactId: '55555555-5555-4555-8555-555555555555', created: true, tagsAssigned: ['Booking', 'Appointment'] })),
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
      if (table === 'booking_services') {
        return {
          select: () => ({
            eq: () => ({
              eq: () => ({
                maybeSingle: async () => ({ data: mockServiceRow, error: null }),
              }),
            }),
          }),
        };
      }
      if (table === 'tenants') {
        return {
          select: () => ({
            eq: () => ({
              single: async () => ({ data: { name: 'Test Clinic' }, error: null }),
            }),
          }),
        };
      }
      if (table === 'bookings') {
        return {
          insert: (payload: Record<string, unknown>) => {
            lastInsertedPayload = payload;
            return {
              select: () => ({
                single: async () => mockInsertResult,
              }),
            };
          },
        };
      }
      throw new Error(`Unexpected table via service client: ${table}`);
    },
  })),
}));

const { POST } = await import('./route');

function makeRequest(body: unknown) {
  return new NextRequest('https://app.test/api/v1/bookings', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

describe('POST /api/v1/bookings', () => {
  beforeEach(() => {
    lastInsertedPayload = null;
    mockServiceRow = {
      id: SERVICE_ID,
      name: 'Consultation',
      booking_kind: 'appointment',
      meeting_type: 'in_person',
      price_minor: 150000, // INR 1500.00
      currency: 'INR',
      duration_minutes: 45,
      buffer_before_minutes: 0,
      buffer_after_minutes: 0,
      payment_mode: 'online_full',
      deposit_value: 0,
      hold_ttl_minutes: 10,
      is_active: true,
    };
    mockInsertResult = {
      data: {
        id: '44444444-4444-4444-8444-444444444444',
        status: 'hold',
        starts_at: '2027-01-10T10:00:00.000Z',
        ends_at: '2027-01-10T10:45:00.000Z',
        price_minor: 300000,
        currency: 'INR',
        hold_expires_at: '2027-01-10T09:50:00.000Z',
        customer_email: null,
      },
      error: null,
    };
  });

  it('returns 409 when PostgreSQL GiST exclusion constraint (23P01) blocks a double-booking', async () => {
    mockInsertResult = {
      data: null,
      error: { code: '23P01', message: 'conflicting key value violates exclusion constraint' },
    };

    const res = await POST(
      makeRequest({
        serviceId: SERVICE_ID,
        customerName: 'Asha Rao',
        customerPhone: '+919876543210',
        startsAtIso: '2027-01-10T10:00:00.000Z',
        quantity: 1,
        idempotencyKey: 'idem-key-race-001',
      })
    );

    expect(res.status).toBe(409);
    const json = (await res.json()) as { error: string };
    expect(json.error).toMatch(/just reserved/i);
  });

  it('returns 409 on duplicate idempotency_key (23505)', async () => {
    mockInsertResult = {
      data: null,
      error: { code: '23505', message: 'duplicate key value' },
    };

    const res = await POST(
      makeRequest({
        serviceId: SERVICE_ID,
        customerName: 'Asha Rao',
        customerPhone: '+919876543210',
        startsAtIso: '2027-01-10T10:00:00.000Z',
        quantity: 1,
        idempotencyKey: 'idem-key-dup-001',
      })
    );

    expect(res.status).toBe(409);
    const json = (await res.json()) as { error: string };
    expect(json.error).toMatch(/idempotency_key/i);
  });

  it('recomputes authoritative price and duration from DB and ignores any tampered client fields', async () => {
    const res = await POST(
      makeRequest({
        serviceId: SERVICE_ID,
        customerName: 'Rohan Mehta',
        customerPhone: '9876543210',
        startsAtIso: '2027-01-10T10:00:00.000Z',
        quantity: 2,
        priceMinor: 1, // tampered client field must be ignored
        durationMinutes: 1, // tampered client field must be ignored
        idempotencyKey: 'idem-key-auth-price-001',
      })
    );

    expect(res.status).toBe(201);
    expect(lastInsertedPayload).not.toBeNull();
    expect(lastInsertedPayload?.tenant_id).toBe(TENANT_ID);
    expect(lastInsertedPayload?.price_minor).toBe(300000);
    expect(lastInsertedPayload?.ends_at).toBe('2027-01-10T10:45:00.000Z');
    expect(lastInsertedPayload?.customer_phone_e164).toBe('+919876543210');
    expect(lastInsertedPayload?.status).toBe('hold');
    const json = (await res.json()) as { publicToken: string };
    expect(typeof json.publicToken).toBe('string');
    expect(json.publicToken.length).toBeGreaterThanOrEqual(16);
  });

  it('rejects invalid phone numbers with 400', async () => {
    const res = await POST(
      makeRequest({
        serviceId: SERVICE_ID,
        customerName: 'Bad Phone',
        customerPhone: '12345',
        startsAtIso: '2027-01-10T10:00:00.000Z',
        quantity: 1,
        idempotencyKey: 'idem-key-bad-phone',
      })
    );
    expect(res.status).toBe(400);
  });

  it('fails closed (500) instead of confirming for free when payment_mode is invalid', async () => {
    mockServiceRow = {
      ...mockServiceRow!,
      payment_mode: 'unexpected_mode',
    };
    const res = await POST(
      makeRequest({
        serviceId: SERVICE_ID,
        customerName: 'Fail Closed Test',
        customerPhone: '+919876543210',
        startsAtIso: '2027-01-10T10:00:00.000Z',
        quantity: 1,
        idempotencyKey: 'idem-key-fail-closed',
      })
    );
    expect(res.status).toBe(500);
    expect(lastInsertedPayload).toBeNull();
  });
});
