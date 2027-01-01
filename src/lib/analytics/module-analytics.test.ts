import { describe, expect, it } from 'vitest';
import {
  computeBookingsAnalytics,
  computeCommerceAnalytics,
  getAnalyticsBucket,
  parseAnalyticsRange,
} from './module-analytics';

describe('module-analytics', () => {
  const NOW = Date.parse('2027-01-15T12:00:00Z');

  it('parses range presets, custom ranges, and granularity defaults', () => {
    const r7 = parseAnalyticsRange(new URLSearchParams('range=7d'), NOW);
    expect(r7.range).toBe('7d');
    expect(r7.granularity).toBe('daily');
    expect(r7.prevFromMs).not.toBeNull();

    const r90 = parseAnalyticsRange(new URLSearchParams('range=90d'), NOW);
    expect(r90.granularity).toBe('weekly');

    const rAll = parseAnalyticsRange(new URLSearchParams('range=all'), NOW);
    expect(rAll.fromMs).toBeNull();
    expect(rAll.prevFromMs).toBeNull();

    const rCustom = parseAnalyticsRange(
      new URLSearchParams('range=custom&from=2027-01-01&to=2027-01-10&granularity=monthly'),
      NOW
    );
    expect(rCustom.granularity).toBe('monthly');
    expect(rCustom.fromMs! < rCustom.toMs!).toBe(true);
  });

  it('buckets dates in IST correctly across daily/weekly/monthly/yearly', () => {
    const iso = '2027-01-14T20:00:00Z'; // 2027-01-15 01:30 IST
    expect(getAnalyticsBucket(iso, 'daily').key).toBe('2027-01-15');
    expect(getAnalyticsBucket(iso, 'monthly').key).toBe('2027-01');
    expect(getAnalyticsBucket(iso, 'yearly').key).toBe('2027');
    expect(getAnalyticsBucket(iso, 'weekly').key).toBe('2027-01-11');
  });

  it('computes bookings KPIs, deltas, staff performance, repeat rate, and insights', () => {
    const range = parseAnalyticsRange(new URLSearchParams('range=30d'), NOW);
    const out = computeBookingsAnalytics({
      defaultCurrency: 'INR',
      range,
      bookings: [
        {
          id: 'b1', service_id: 's1', service_name: 'Dental Consult', booking_kind: 'appointment',
          staff_id: 'st1', staff_name: 'Dr. Ayesha', resource_id: 'r1', resource_name: 'Room 1',
          customer_name: 'A', customer_phone_e164: '+919999000001', customer_email: null,
          starts_at: '2027-01-10T05:00:00Z', created_at: '2027-01-09T05:00:00Z',
          status: 'completed', price_minor: 50000, currency: 'INR', paid_minor: 50000,
        },
        {
          id: 'b2', service_id: 's1', service_name: 'Dental Consult', booking_kind: 'appointment',
          staff_id: 'st1', staff_name: 'Dr. Ayesha', resource_id: 'r1', resource_name: 'Room 1',
          customer_name: 'A', customer_phone_e164: '+919999000001', customer_email: null,
          starts_at: '2027-01-12T05:00:00Z', created_at: '2027-01-11T05:00:00Z',
          status: 'pending_payment', price_minor: 50000, currency: 'INR', paid_minor: 0,
        },
        {
          id: 'b3', service_id: 's2', service_name: 'Demo Call', booking_kind: 'meeting',
          staff_id: 'st2', staff_name: 'Ali', resource_id: null, resource_name: null,
          customer_name: 'B', customer_phone_e164: '+919999000002', customer_email: null,
          starts_at: '2027-01-13T05:00:00Z', created_at: '2027-01-12T05:00:00Z',
          status: 'cancelled', price_minor: 30000, currency: 'INR',
        },
        // Previous window booking
        {
          id: 'b0', service_id: 's1', service_name: 'Dental Consult', booking_kind: 'appointment',
          staff_id: 'st1', staff_name: 'Dr. Ayesha', resource_id: null, resource_name: null,
          customer_name: 'C', customer_phone_e164: '+919999000003', customer_email: null,
          starts_at: '2026-12-01T05:00:00Z', created_at: '2026-12-01T05:00:00Z',
          status: 'completed', price_minor: 50000, currency: 'INR', paid_minor: 50000,
        },
      ],
    });
    expect(out.kpis.totalBookings).toBe(3);
    expect(out.kpis.appointmentsCount).toBe(2);
    expect(out.kpis.meetingsCount).toBe(1);
    expect(out.kpis.collectedRevenueMinor).toBe(50000);
    expect(out.kpis.pendingRevenueMinor).toBe(50000);
    expect(out.kpis.repeatCustomers).toBe(1);
    expect(out.kpis.repeatRatePct).toBe(50);
    expect(out.kpis.deltas.bookingsPct).toBe(200);
    expect(out.staffPerformance[0]?.name).toBe('Dr. Ayesha');
    expect(out.insights.some((i) => i.tone === 'warn')).toBe(true);
  });

  it('computes commerce KPIs, low-stock alerts, channel breakdown, and filters', () => {
    const range = parseAnalyticsRange(new URLSearchParams('range=30d'), NOW);
    const out = computeCommerceAnalytics({
      defaultCurrency: 'INR',
      range,
      products: [
        {
          id: 'p1', name: 'Book', item_type: 'physical', category: 'Books', is_active: true,
          product_variants: [{ sku: 'BK-1', price_minor: 49900, track_inventory: true, stock_qty: 2 }],
        },
        {
          id: 'p2', name: 'Course', item_type: 'digital', category: 'Courses', is_active: true,
          product_variants: [{ sku: 'CR-1', price_minor: 100000, track_inventory: false, stock_qty: 0 }],
        },
      ],
      orders: [
        {
          id: 'o1', order_number: 'ORD-1', channel: 'qr_code', customer_name: 'Riya',
          customer_phone_e164: '+919999111111', customer_email: null, status: 'paid',
          payment_status: 'paid', fulfillment_status: 'completed',
          subtotal_minor: 49900, discount_minor: 0, tax_minor: 0, shipping_minor: 5000,
          total_minor: 54900, amount_paid_minor: 54900, currency: 'INR', created_at: '2027-01-12T10:00:00Z',
          order_items: [{ sku_snapshot: 'BK-1', name_snapshot: 'Book', quantity: 1, line_total_minor: 49900 }],
        },
        {
          id: 'o2', order_number: 'ORD-2', channel: 'whatsapp', customer_name: 'Sam',
          customer_phone_e164: '+919999222222', customer_email: null, status: 'pending_payment',
          payment_status: 'pending_verification', fulfillment_status: 'new',
          subtotal_minor: 100000, discount_minor: 10000, tax_minor: 0, shipping_minor: 0,
          total_minor: 90000, amount_paid_minor: 0, currency: 'INR', created_at: '2027-01-13T10:00:00Z',
          order_items: [{ sku_snapshot: 'CR-1', name_snapshot: 'Course', quantity: 1, line_total_minor: 100000 }],
        },
      ],
    });
    expect(out.kpis.totalOrders).toBe(2);
    expect(out.kpis.collectedRevenueMinor).toBe(54900);
    expect(out.kpis.pendingRevenueMinor).toBe(90000);
    expect(out.kpis.discountTotalMinor).toBe(10000);
    expect(out.kpis.lowStockCount).toBe(1);
    expect(out.lowStockItems[0]?.sku).toBe('BK-1');
    expect(out.channelBreakdown.length).toBe(2);
    expect(out.topProducts[0]?.sku).toBe('CR-1');
  });
});
