import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { requirePermission } from '@/lib/tenancy/context';
import { toErrorResponse } from '@/lib/auth/account';
import { createClient } from '@/lib/supabase/server';
import { createServiceClient } from '@/lib/supabase/service';

const CreateRefundSchema = z.object({
  intentId: z.string().uuid(),
  amountMinor: z.number().int().positive(),
  reason: z.string().trim().min(3).max(400),
});

/** Tenant-scoped refunds queue (guarded by `payments:read` / `payments:refund`). */
export async function GET() {
  try {
    const ctx = await requirePermission('payments:read');
    const supabase = await createClient();
    const { data, error } = await supabase
      .from('refunds')
      .select('id, intent_id, amount_minor, currency, reason, provider_refund_id, status, requested_by, created_at')
      .eq('tenant_id', ctx.tenantId)
      .order('created_at', { ascending: false })
      .limit(100);

    if (error) return NextResponse.json({ error: 'Could not load refunds' }, { status: 500 });
    return NextResponse.json({ data: data ?? [] });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function POST(request: NextRequest) {
  try {
    const ctx = await requirePermission('payments:refund');
    const parsed = CreateRefundSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json({ error: 'Invalid refund request', issues: parsed.error.flatten().fieldErrors }, { status: 400 });
    }

    const admin = createServiceClient();
    const { data: intent } = await admin
      .from('payment_intents')
      .select('id, tenant_id, amount_minor, amount_paid_minor, currency, status')
      .eq('id', parsed.data.intentId)
      .eq('tenant_id', ctx.tenantId)
      .maybeSingle();

    if (!intent) {
      return NextResponse.json({ error: 'Payment intent not found' }, { status: 404 });
    }
    const maxRefundable = Number(intent.amount_paid_minor || intent.amount_minor);
    if (!['paid', 'partially_paid', 'partially_refunded', 'offline_verified'].includes(intent.status)) {
      return NextResponse.json(
        { error: `Cannot refund intent in status "${intent.status}". Only verified paid intents can be refunded.` },
        { status: 409 }
      );
    }
    if (parsed.data.amountMinor > maxRefundable) {
      return NextResponse.json({ error: 'Refund amount exceeds captured amount.' }, { status: 400 });
    }

    const { data: refund, error } = await admin
      .from('refunds')
      .insert({
        intent_id: intent.id,
        tenant_id: ctx.tenantId,
        amount_minor: parsed.data.amountMinor,
        currency: intent.currency,
        reason: parsed.data.reason,
        status: 'pending',
        requested_by: ctx.userId,
      })
      .select('id, intent_id, amount_minor, currency, reason, status, created_at')
      .single();

    if (error || !refund) {
      return NextResponse.json({ error: 'Could not record refund request' }, { status: 500 });
    }

    await admin
      .from('payment_intents')
      .update({ status: 'refund_pending', updated_at: new Date().toISOString() })
      .eq('id', intent.id)
      .eq('tenant_id', ctx.tenantId);

    await admin.from('audit_logs').insert({
      tenant_id: ctx.tenantId,
      actor_user_id: ctx.userId,
      action: 'payment.refund_requested',
      target_type: 'refund',
      target_id: refund.id,
      metadata: { intent_id: intent.id, amount_minor: parsed.data.amountMinor, currency: intent.currency },
    });

    return NextResponse.json({ ok: true, data: refund }, { status: 201 });
  } catch (err) {
    return toErrorResponse(err);
  }
}
