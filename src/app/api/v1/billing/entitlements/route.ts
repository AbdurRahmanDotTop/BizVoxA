import { NextResponse } from 'next/server';
import { resolveTenantContext } from '@/lib/tenancy/context';
import { toErrorResponse } from '@/lib/auth/account';
import { getTenantFeatureMatrix, PLAN_GATED_MODULES } from '@/lib/billing/feature-access';

export const dynamic = 'force-dynamic';

/**
 * Returns the authenticated tenant's live plan, subscription status,
 * resolved feature entitlement matrix, and eligible upgrade plans.
 */
export async function GET() {
  try {
    const ctx = await resolveTenantContext();
    const matrix = await getTenantFeatureMatrix(ctx.tenantId);
    return NextResponse.json({
      ...matrix,
      moduleMeta: PLAN_GATED_MODULES,
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}
