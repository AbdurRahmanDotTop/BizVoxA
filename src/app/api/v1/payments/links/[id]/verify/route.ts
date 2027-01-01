import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { requirePermission } from '@/lib/tenancy/context';
import { toErrorResponse } from '@/lib/auth/account';
import { createServiceClient } from '@/lib/supabase/service';
import { reconcileAndSettleTenantIntent } from '@/lib/payments/tenant-settlement';

/**
 * Tenant-scoped server-side payment status sync / reconciliation endpoint.
 * Strictly isolated to `ctx.tenantId` — reuses `reconcileAndSettleTenantIntent`.
 */
export async function POST(
  _request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const ctx = await requirePermission('payments:read');
    const { id } = await context.params;
    if (!z.string().uuid().safeParse(id).success) {
      return NextResponse.json({ error: 'Invalid payment intent id' }, { status: 400 });
    }

    const admin = createServiceClient();
    const { data: intent } = await admin
      .from('payment_intents')
      .select('id, tenant_id, connection_id, purpose_type, purpose_id, amount_minor, amount_paid_minor, currency, status, provider_reference_id')
      .eq('id', id)
      .eq('tenant_id', ctx.tenantId)
      .maybeSingle();

    if (!intent) {
      return NextResponse.json({ error: 'Payment intent not found' }, { status: 404 });
    }

    const result = await reconcileAndSettleTenantIntent({ admin, intent });

    if (result.outcome === 'matched' || result.outcome === 'failed' || result.outcome === 'disputed') {
      await admin.from('audit_logs').insert({
        tenant_id: ctx.tenantId,
        actor_user_id: ctx.userId,
        action: 'payment_intent.verified',
        target_type: 'payment_intent',
        target_id: intent.id,
        metadata: { outcome: result.outcome, status: result.status, rawStatus: result.rawStatus },
      });
    }

    return NextResponse.json({ ok: true, result });
  } catch (err) {
    return toErrorResponse(err);
  }
}
