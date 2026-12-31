import { describe, expect, it } from 'vitest';
import { resolveNextHigherPlan } from './plan-hierarchy';

const DEFAULT_PLANS = [
  { id: 'p-agency', name: 'Agency', sort_order: 4, is_active: true, is_custom_quote: false },
  { id: 'p-starter', name: 'Starter', sort_order: 1, is_active: true, is_custom_quote: false },
  { id: 'p-enterprise', name: 'Enterprise', sort_order: 5, is_active: true, is_custom_quote: true },
  { id: 'p-business', name: 'Business', sort_order: 3, is_active: true, is_custom_quote: false },
  { id: 'p-growth', name: 'Growth', sort_order: 2, is_active: true, is_custom_quote: false },
];

describe('resolveNextHigherPlan (dynamic Admin Panel hierarchy)', () => {
  it('selects Starter -> Growth -> Business -> Agency strictly by sort_order', () => {
    expect(resolveNextHigherPlan(DEFAULT_PLANS, 'p-starter').nextPlan?.id).toBe('p-growth');
    expect(resolveNextHigherPlan(DEFAULT_PLANS, 'p-growth').nextPlan?.id).toBe('p-business');
    expect(resolveNextHigherPlan(DEFAULT_PLANS, 'p-business').nextPlan?.id).toBe('p-agency');

    const agency = resolveNextHigherPlan(DEFAULT_PLANS, 'p-agency');
    expect(agency.nextPlan).toBeNull();
    expect(agency.hasHigherPlan).toBe(false);
    expect(agency.isOnHighestPlan).toBe(true);
  });

  it('skips inactive plans and respects renamed/custom Admin Panel plans', () => {
    const custom = [
      { id: 'c1', name: 'Basic Tier', sort_order: 10, is_active: true, is_custom_quote: false },
      { id: 'c2', name: 'Retired Mid', sort_order: 20, is_active: false, is_custom_quote: false },
      { id: 'c3', name: 'Scale Tier', sort_order: 30, is_active: true, is_custom_quote: false },
    ];
    expect(resolveNextHigherPlan(custom, 'c1').nextPlan?.id).toBe('c3');
    expect(resolveNextHigherPlan(custom, 'c3').isOnHighestPlan).toBe(true);
  });

  it('selects first eligible plan when tenant has no active plan yet', () => {
    expect(resolveNextHigherPlan(DEFAULT_PLANS, null).nextPlan?.id).toBe('p-starter');
  });

  it('handles current plan outside self-serve list using currentPlanSortOrder', () => {
    expect(resolveNextHigherPlan(DEFAULT_PLANS, 'p-enterprise', 5).nextPlan).toBeNull();
    expect(resolveNextHigherPlan(DEFAULT_PLANS, 'p-legacy-low', 0).nextPlan?.id).toBe('p-starter');
  });
});
