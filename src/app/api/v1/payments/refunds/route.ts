import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { requirePermission } from '@/lib/tenancy/context';
import { toErrorResponse } from '@/lib/auth/account';
import { createClient } from '@/lib/supabase/server';
import { createServiceClient } from '@/lib/supabase/service';
import { decrypt } from '@/lib/whatsapp/encryption';
import { RazorpayAdapter } from '@/lib/payments/razorpay';
import { StripeAdapter } from '@/lib/payments/stripe';
import { GATEWAY_REGISTRY } from '@/lib/payments/registry';
import type { PaymentProvider } from '@/lib/payments/adapter';

const CreateRefundSchema = z.object({
  intentId: z.string().uuid(),
  amountMinor: z.number().int().positive(),
  reason: z.string().trim().min(3).max(400),
});

/** Tenant-scoped refunds queue & provider execution (Razorpay & Stripe live API refunds!). */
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
      .select('id, tenant_id, connection_id, amount_minor, amount_paid_minor, currency, status, provider_reference_id')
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

    let refundStatus: 'pending' | 'processed' | 'failed' = 'pending';
    let providerRefundId: string | null = null;
    let providerNote = 'Refund recorded for manual processing inside your gateway dashboard or offline settlement.';

    // Execute live API refund for Razorpay / Stripe when captured transaction exists
    if (intent.connection_id && intent.status !== 'offline_verified') {
      const [{ data: conn }, { data: tx }] = await Promise.all([
        admin
          .from('payment_provider_connections')
          .select('id, provider, environment, key_id_enc, key_secret_enc, webhook_secret_enc')
          .eq('id', intent.connection_id)
          .eq('tenant_id', ctx.tenantId)
          .maybeSingle(),
        admin
          .from('payment_transactions')
          .select('provider_payment_id')
          .eq('intent_id', intent.id)
          .eq('tenant_id', ctx.tenantId)
          .eq('kind', 'capture')
          .order('created_at', { ascending: false })
          .limit(1)
          .maybeSingle(),
      ]);

      const providerKey = conn?.provider as PaymentProvider | undefined;
      if (conn && providerKey && !GATEWAY_REGISTRY[providerKey]?.isOffline) {
        const refId = tx?.provider_payment_id || intent.provider_reference_id;
        try {
          if (providerKey === 'razorpay' && refId?.startsWith('pay_')) {
            const rzp = new RazorpayAdapter({
              keyId: decrypt(conn.key_id_enc),
              keySecret: decrypt(conn.key_secret_enc),
              webhookSecret: conn.webhook_secret_enc ? decrypt(conn.webhook_secret_enc) : '',
            });
            const res = await rzp.refundPayment({
              providerPaymentId: refId,
              amountMinor: parsed.data.amountMinor,
              idempotencyNote: parsed.data.reason.slice(0, 80),
            });
            providerRefundId = res.providerRefundId;
            refundStatus = 'processed';
            providerNote = `Razorpay refund executed (${res.providerRefundId}).`;
          } else if (providerKey === 'stripe' && refId?.startsWith('pi_')) {
            const stripe = new StripeAdapter({
              secretKey: decrypt(conn.key_secret_enc),
              webhookSecret: conn.webhook_secret_enc ? decrypt(conn.webhook_secret_enc) : '',
              environment: conn.environment as 'sandbox' | 'live',
            });
            const res = await stripe.createRefund(refId, parsed.data.amountMinor);
            providerRefundId = res.refundId;
            refundStatus = res.status === 'failed' ? 'failed' : 'processed';
            providerNote = `Stripe refund executed (${res.refundId}, ${res.status}).`;
          }
        } catch (err) {
          refundStatus = 'failed';
          providerNote = err instanceof Error ? err.message : 'Provider refund API error.';
        }
      }
    }

    const { data: refund, error } = await admin
      .from('refunds')
      .insert({
        intent_id: intent.id,
        tenant_id: ctx.tenantId,
        amount_minor: parsed.data.amountMinor,
        currency: intent.currency,
        reason: parsed.data.reason,
        provider_refund_id: providerRefundId,
        status: refundStatus,
        requested_by: ctx.userId,
      })
      .select('id, intent_id, amount_minor, currency, reason, provider_refund_id, status, created_at')
      .single();

    if (error || !refund) {
      return NextResponse.json({ error: 'Could not record refund request' }, { status: 500 });
    }

    const nextIntentStatus =
      refundStatus === 'processed'
        ? parsed.data.amountMinor >= maxRefundable
          ? 'refunded'
          : 'partially_refunded'
        : refundStatus === 'pending'
          ? 'refund_pending'
          : intent.status;

    if (nextIntentStatus !== intent.status) {
      await admin
        .from('payment_intents')
        .update({ status: nextIntentStatus, updated_at: new Date().toISOString() })
        .eq('id', intent.id)
        .eq('tenant_id', ctx.tenantId);
    }

    if (refundStatus === 'processed') {
      await admin.from('payment_transactions').insert({
        intent_id: intent.id,
        tenant_id: ctx.tenantId,
        provider_payment_id: providerRefundId,
        amount_minor: parsed.data.amountMinor,
        currency: intent.currency,
        kind: 'refund',
        verified_server_side: true,
      });
    }

    await admin.from('audit_logs').insert({
      tenant_id: ctx.tenantId,
      actor_user_id: ctx.userId,
      action: 'payment.refund_requested',
      target_type: 'refund',
      target_id: refund.id,
      metadata: {
        intent_id: intent.id,
        amount_minor: parsed.data.amountMinor,
        currency: intent.currency,
        status: refundStatus,
        provider_refund_id: providerRefundId,
      },
    });

    return NextResponse.json({ ok: true, data: refund, note: providerNote }, { status: refundStatus === 'failed' ? 502 : 201 });
  } catch (err) {
    return toErrorResponse(err);
  }
}
