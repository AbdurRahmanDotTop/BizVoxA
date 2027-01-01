import { describe, expect, it } from 'vitest';
import {
  DEFAULT_COMMERCE_CONFIG,
  canTransitionFulfillment,
  computeOrderPayableNowMinor,
  computeOrderTotals,
  generateOrderNumber,
  isWithinPolicyWindow,
  parseCommerceConfig,
  resolveCartPaymentPolicy,
  sanitizeSafeMediaOrLinkUrl,
} from './store-config';

describe('commerce store-config helpers', () => {
  it('computes totals with tax & shipping strictly for physical delivery', () => {
    const phys = computeOrderTotals({
      subtotalMinor: 100_000,
      taxBps: 1800,
      shippingFlatMinor: 5_000,
      hasPhysicalDelivery: true,
      paymentMode: 'online_full',
      depositValue: 0,
    });
    expect(phys.taxMinor).toBe(18_000);
    expect(phys.shippingMinor).toBe(5_000);
    expect(phys.totalMinor).toBe(123_000);
    expect(phys.amountPayableNowMinor).toBe(123_000);
    expect(phys.balanceAfterAdvanceMinor).toBe(0);

    const digital = computeOrderTotals({
      subtotalMinor: 100_000,
      taxBps: 1800,
      shippingFlatMinor: 5_000,
      hasPhysicalDelivery: false,
      paymentMode: 'deposit_percent',
      depositValue: 25,
    });
    expect(digital.shippingMinor).toBe(0);
    expect(digital.totalMinor).toBe(118_000);
    expect(digital.amountPayableNowMinor).toBe(29_500);
    expect(digital.balanceAfterAdvanceMinor).toBe(88_500);
  });

  it('caps fixed deposits and pay_later properly', () => {
    expect(computeOrderPayableNowMinor({ totalMinor: 5000, paymentMode: 'deposit_fixed', depositValue: 99999 })).toBe(5000);
    expect(computeOrderPayableNowMinor({ totalMinor: 5000, paymentMode: 'pay_later', depositValue: 1000 })).toBe(0);
    expect(computeOrderPayableNowMinor({ totalMinor: 5000, paymentMode: 'offline_allowed', depositValue: 0 })).toBe(5000);
  });

  it('enforces fulfillment state machine and policy windows', () => {
    expect(canTransitionFulfillment('new', 'confirmed')).toBe(true);
    expect(canTransitionFulfillment('delivered', 'cancelled')).toBe(false);
    expect(canTransitionFulfillment('cancelled', 'shipped')).toBe(false);

    const now = Date.parse('2027-01-01T10:00:00Z');
    expect(
      isWithinPolicyWindow({ targetIso: '2027-01-03T10:00:00Z', windowHours: 24, allow: true, nowMs: now }).allowed
    ).toBe(true);
    expect(
      isWithinPolicyWindow({ targetIso: '2027-01-01T20:00:00Z', windowHours: 24, allow: true, nowMs: now }).allowed
    ).toBe(false);
    expect(
      isWithinPolicyWindow({ targetIso: '2027-01-10T10:00:00Z', windowHours: 0, allow: false, nowMs: now }).allowed
    ).toBe(false);
  });

  it('sanitizes unsafe URLs and resolves partial payment policies safely', () => {
    expect(sanitizeSafeMediaOrLinkUrl('javascript:alert(1)')).toBeNull();
    expect(sanitizeSafeMediaOrLinkUrl('https://cdn.example.com/item.png')).toBe('https://cdn.example.com/item.png');
    expect(generateOrderNumber(new Date('2027-01-01T00:00:00Z'))).toMatch(/^ORD-2027-[A-F0-9]{6}$/);

    const cfg = parseCommerceConfig({ ...DEFAULT_COMMERCE_CONFIG, allowPartialPayment: false });
    expect(
      resolveCartPaymentPolicy({
        items: [{ paymentMode: 'deposit_percent', depositValue: 30, lineTotalMinor: 10000 }],
        config: cfg,
      })
    ).toEqual({ mode: 'online_full', depositValue: 0 });
  });
});
