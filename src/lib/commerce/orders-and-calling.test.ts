import { describe, expect, it } from 'vitest';
import {
  evaluateCallingEligibility,
  recomputeOrderFromCatalog,
} from './orders-and-calling';

describe('Phase 9: commerce price recompute & capability-gated calling', () => {
  const catalog = [
    { sku: 'SKU-1', name: 'Starter Kit', unitPriceMinor: 50000, trackInventory: true, stockQty: 2, isActive: true },
  ];

  it('flags spoofed/stale cart prices and recomputes from authoritative catalog', () => {
    const res = recomputeOrderFromCatalog(
      [{ sku: 'SKU-1', quantity: 2, clientClaimedPriceMinor: 100 }],
      catalog
    );
    expect(res.ok).toBe(true);
    expect(res.priceChanged).toBe(true);
    expect(res.subtotalMinor).toBe(100000);
  });

  it('rejects insufficient stock cleanly', () => {
    const res = recomputeOrderFromCatalog([{ sku: 'SKU-1', quantity: 5 }], catalog);
    expect(res.ok).toBe(false);
    expect(res.issues[0]).toContain('Insufficient stock');
  });

  it('fails closed on calling until all 4 Meta/country/flag/consent requirements pass', () => {
    expect(
      evaluateCallingEligibility({
        callingFeatureFlag: true,
        metaCallingApproved: false,
        countryEligible: true,
        userCallConsentGranted: true,
      })
    ).toEqual({ allowed: false, missingRequirements: ['meta_calling_permission'] });

    expect(
      evaluateCallingEligibility({
        callingFeatureFlag: true,
        metaCallingApproved: true,
        countryEligible: true,
        userCallConsentGranted: true,
      }).allowed
    ).toBe(true);
  });
});
