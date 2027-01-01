import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { requirePermission } from '@/lib/tenancy/context';
import { toErrorResponse } from '@/lib/auth/account';
import { canVerifyOfflinePayment } from '@/lib/payments/adapter';
import { createServiceClient } from '@/lib/supabase/service';
import { emitLog } from '@/lib/observability/redact-logger';

const VerifyOfflineSchema = z.object({
  decision: z.enum(['approve', 'reject']),
  receivedAmountMinor: z.number().int().positive(),
  referenceNote: z.string().trim().min(3).max(500),
  hasSecondApprover: z.boolean().default(false),
  secondApproverUserId: z.string().uuid().optional(),
});

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const ctx = await requirePermission('payments:verify_offline');
    const { id } = await context.params;
    if (!z.string().uuid().safeParse(id).success) {
      return NextResponse.json({ error: 'Invalid offline payment record id' }, { status: 400 });
    }

    const parsed = VerifyOfflineSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json(
        { error: 'Invalid verification payload', issues: parsed.error.flatten().fieldErrors },
        { status: 400 }
      );
    }

    const admin = createServiceClient();
    const { data: record, error: loadErr } = await admin
      .from('offline_payment_records')
      .select('id, intent_id, tenant_id, claimed_amount_minor, status')
      .eq('id', id)
      .eq('tenant_id', ctx.tenantId)
      .maybeSingle();

    if (loadErr) {
      return NextResponse.json({ error: 'Could not load offline payment record' }, { status: 500 });
    }
    if (!record) {
      return NextResponse.json({ error: 'Offline payment record not found' }, { status: 404 });
    }
    if (record.status !== 'offline_awaiting_verification') {
      return NextResponse.json({ error: 'Offline payment record has already been reviewed' }, { status: 409 });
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

    if (parsed.data.decision === 'approve' && parsed.data.receivedAmountMinor !== record.claimed_amount_minor) {
      return NextResponse.json(
        { error: 'Received amount does not match claimed amount; reject or record partial payment separately.' },
        { status: 409 }
      );
    }

    const nextStatus = parsed.data.decision === 'approve' ? 'offline_verified' : 'rejected';
    const nowIso = new Date().toISOString();

    const { error: updateErr } = await admin
      .from('offline_payment_records')
      .update({
        status: nextStatus,
        reference_note: parsed.data.referenceNote,
        verified_by: ctx.userId,
        second_approver_by: parsed.data.secondApproverUserId ?? null,
        verified_at: nowIso,
      })
      .eq('id', record.id)
      .eq('tenant_id', ctx.tenantId);

    if (updateErr) {
      return NextResponse.json({ error: 'Could not update offline payment record' }, { status: 500 });
    }

    if (nextStatus === 'offline_verified') {
      const { data: intent } = await admin
        .from('payment_intents')
        .update({
          status: 'offline_verified',
          amount_paid_minor: parsed.data.receivedAmountMinor,
          updated_at: nowIso,
        })
        .eq('id', record.intent_id)
        .eq('tenant_id', ctx.tenantId)
        .select('id, purpose_type, purpose_id, currency')
        .maybeSingle();

      // Synchronize linked order or booking strictly within ctx.tenantId
      if (intent?.purpose_type === 'order' && intent.purpose_id) {
        const { data: ord } = await admin
          .from('orders')
          .select('id, status, total_minor, amount_paid_minor, fulfillment_status')
          .eq('id', intent.purpose_id)
          .eq('tenant_id', ctx.tenantId)
          .maybeSingle();
        if (ord) {
          const newPaid = Number(ord.amount_paid_minor ?? 0) + Number(parsed.data.receivedAmountMinor);
          const fullyPaid = newPaid >= Number(ord.total_minor);
          await admin
            .from('orders')
            .update({
              status: 'paid',
              amount_paid_minor: newPaid,
              payment_status: fullyPaid ? 'paid' : 'partial',
              fulfillment_status: ord.fulfillment_status === 'new' ? 'confirmed' : ord.fulfillment_status,
              updated_at: nowIso,
            })
            .eq('id', ord.id)
            .eq('tenant_id', ctx.tenantId);
          await admin.from('order_events').insert({
            order_id: ord.id,
            tenant_id: ctx.tenantId,
            event_type: 'payment.offline_verified',
            from_status: ord.status,
            to_status: 'paid',
            actor_user_id: ctx.userId,
            note: `Offline payment verified (${parsed.data.referenceNote})`,
            metadata: { intentId: intent.id, amountMinor: parsed.data.receivedAmountMinor, newPaid },
          });
        }
      } else if (intent?.purpose_type === 'booking' && intent.purpose_id) {
        await admin
          .from('bookings')
          .update({ status: 'confirmed', hold_expires_at: null, updated_at: nowIso })
          .eq('id', intent.purpose_id)
          .eq('tenant_id', ctx.tenantId)
          .in('status', ['hold', 'pending_payment']);
        await admin
          .from('booking_payments')
          .upsert({ booking_id: intent.purpose_id, intent_id: intent.id }, { onConflict: 'booking_id,intent_id' });
      }
    }

    await admin.from('audit_logs').insert({
      tenant_id: ctx.tenantId,
      actor_user_id: ctx.userId,
      action: parsed.data.decision === 'approve' ? 'payment.offline_verified' : 'payment.offline_rejected',
      target_type: 'offline_payment_record',
      target_id: record.id,
      metadata: {
        intent_id: record.intent_id,
        decision: parsed.data.decision,
        amount_minor: parsed.data.receivedAmountMinor,
      },
    });

    emitLog('info', 'offline_payment_reviewed', {
      tenant_id: ctx.tenantId,
      meta: {
        claim_id: record.id,
        decision: parsed.data.decision,
        actor_user_id: ctx.userId,
        amount_minor: parsed.data.receivedAmountMinor,
      },
    });

    return NextResponse.json({
      ok: true,
      claimId: record.id,
      intentId: record.intent_id,
      status: nextStatus,
      verifiedBy: ctx.userId,
      verifiedAt: nowIso,
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}
