import { describe, expect, it } from 'vitest';
import { PlanUpgradeRequiredError, toErrorResponse } from '@/lib/auth/account';
import { PLAN_GATED_MODULES } from './feature-access';

describe('plan-based feature access contract', () => {
  it('maps all gated modules cleanly to non-empty routes and labels', () => {
    const keys = Object.keys(PLAN_GATED_MODULES);
    expect(keys.length).toBeGreaterThanOrEqual(10);
    for (const k of keys) {
      const m = PLAN_GATED_MODULES[k];
      expect(m.key).toBe(k);
      expect(m.label.length).toBeGreaterThan(2);
      expect(m.route.startsWith('/')).toBe(true);
    }
  });

  it('serializes PlanUpgradeRequiredError as structured HTTP 403 payload', async () => {
    const err = new PlanUpgradeRequiredError({
      featureKey: 'agency_workspaces',
      featureLabel: 'Agency Multi-Client Workspaces',
      currentPlanName: 'Starter',
      eligiblePlans: [
        { id: 'plan-a', code: 'agency', name: 'Agency' },
        { id: 'plan-e', code: 'enterprise', name: 'Enterprise' },
      ],
    });
    const res = toErrorResponse(err);
    expect(res.status).toBe(403);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.code).toBe('PLAN_UPGRADE_REQUIRED');
    expect(body.featureKey).toBe('agency_workspaces');
    expect(body.currentPlanName).toBe('Starter');
    expect(Array.isArray(body.eligiblePlans)).toBe(true);
  });
});
