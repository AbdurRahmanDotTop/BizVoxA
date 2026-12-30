import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { requirePermission } from '@/lib/tenancy/context';
import { toErrorResponse } from '@/lib/auth/account';
import { canVerifyOfflinePayment } from '@/lib/payments/adapter';
import { emitLog } from '@/lib/observability/redact-logger';

const VerifyOfflineSchema = z.object({
  decision: z.enum(['approve', 'reject']),
  receivedAmountMinor: z.number().int().positive(),
  referenceNote: z.string().trim().min(3).max(500),
  hasSecondApprover: z.boolean().default(false),
});

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const ctx = await requirePermission('payments:verify_offline');
    const { id } = await context.params;
    if (!z.string().uuid().safeParse(id).success) {
      return NextResponse.json({ error: 'Invalid offline claim id' }, { status: 400 });
    }

    const parsed = VerifyOfflineSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json({ error: 'Invalid verification payload', issues: parsed.error.flatten().fieldErrors }, { status: 400 });
    }

    const check = canVerifyOfflinePayment({
      actorIsAuthorizedStaff: true,
      isAutomatedOcrOrCustomer: false,
      amountMinor: parsed.data.receivedAmountMinor,
      dualApprovalThresholdMinor: null,
      hasSecondApprover: parsed.data.hasSecondApprover,
    });
    if (!check.allowed) {
      return NextResponse.json({ error: check.reason }, { status: 403 });
    }

    emitLog('info', 'offline_payment_reviewed', {
      tenant_id: ctx.tenantId,
      meta: {
        claim_id: id,
        decision: parsed.data.decision,
        actor_user_id: ctx.userId,
        amount_minor: parsed.data.receivedAmountMinor,
      },
    });

    return NextResponse.json({
      ok: true,
      claimId: id,
      status: parsed.data.decision === 'approve' ? 'offline_verified' : 'rejected',
      verifiedBy: ctx.userId,
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}
