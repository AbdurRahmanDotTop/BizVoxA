import crypto from 'node:crypto';
import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { verifyCashfreeSignature, verifyHmacHexSignature } from '@/lib/payments/adapter';
import { verifyStripeWebhookSignature } from '@/lib/payments/stripe';
import { mapPayGlocalStatus, verifyPayGlocalDigest } from '@/lib/payments/payglocal';
import { activateTenantAfterVerifiedPayment } from '@/lib/activation/gate';
import { createServiceClient } from '@/lib/supabase/service';
import { decrypt } from '@/lib/whatsapp/encryption';

/**
 * INDEPENDENT Platform (Super Admin / BizVoxa SaaS) Payment Webhook Ingress.
 * Supports: razorpay | cashfree | payu | payglocal | stripe | paypal.
 * Rejects manual methods (`upi_qr`, `bank_transfer`, `cash`) with 400.
 * Auto-activates tenant strictly after verified gateway signature + paid status!
 */
export async function POST(
  request: NextRequest,
  context: { params: Promise<{ provider: string; connectionId: string }> }
) {
  const { provider, connectionId } = await context.params;
  if (provider === 'bank_transfer' || provider === 'cash' || provider === 'upi_qr') {
    return NextResponse.json({ error: 'Manual payment methods do not accept automated webhooks.' }, { status: 400 });
  }
  if (!['razorpay', 'cashfree', 'payu', 'payglocal', 'stripe', 'paypal'].includes(provider)) {
    return NextResponse.json({ error: 'Unsupported platform payment provider' }, { status: 404 });
  }

  const rawBody = await request.text();
  if (!rawBody) return NextResponse.json({ error: 'Empty webhook body' }, { status: 400 });

  let webhookSecret: string | undefined;
  const isUuid = z.string().uuid().safeParse(connectionId).success;
  const admin = createServiceClient();

  if (isUuid) {
    const { data: conn } = await admin
      .from('platform_payment_provider_connections')
      .select('webhook_secret_enc, is_active')
      .eq('id', connectionId)
      .eq('provider', provider)
      .maybeSingle();
    if (conn?.is_active && conn.webhook_secret_enc) {
      webhookSecret = decrypt(conn.webhook_secret_enc);
    }
  }
  if (!webhookSecret) {
    webhookSecret = process.env[`PLATFORM_WEBHOOK_SECRET_${provider.toUpperCase()}`];
  }
  if (!webhookSecret) {
    return NextResponse.json({ error: 'Platform webhook secret not configured' }, { status: 503 });
  }

  let valid = false;
  if (provider === 'razorpay') {
    valid = verifyHmacHexSignature(rawBody, request.headers.get('x-razorpay-signature') ?? '', webhookSecret);
  } else if (provider === 'cashfree') {
    valid = verifyCashfreeSignature(
      rawBody,
      request.headers.get('x-webhook-timestamp') ?? '',
      request.headers.get('x-webhook-signature') ?? '',
      webhookSecret
    );
  } else if (provider === 'stripe') {
    valid = verifyStripeWebhookSignature(rawBody, request.headers.get('stripe-signature') ?? '', webhookSecret);
  } else if (provider === 'payglocal') {
    valid = verifyPayGlocalDigest(rawBody, request.headers.get('x-gl-digest') ?? '', webhookSecret);
  } else {
    valid = verifyHmacHexSignature(rawBody, request.headers.get(`x-${provider}-signature`) ?? '', webhookSecret);
  }

  if (!valid) return NextResponse.json({ error: 'Invalid platform webhook signature' }, { status: 401 });

  let payloadObj: Record<string, unknown> = {};
  try { payloadObj = JSON.parse(rawBody) as Record<string, unknown>; } catch { /* noop */ }

  const eventId =
    request.headers.get('x-razorpay-event-id') ??
    request.headers.get('stripe-event-id') ??
    request.headers.get('x-webhook-id') ??
    String(payloadObj.gid ?? payloadObj.event_id ?? `${connectionId}:${crypto.createHash('sha256').update(rawBody).digest('hex')}`);

  try {
    await admin.from('platform_webhook_events').insert({
      provider,
      event_id: eventId,
      connection_id: isUuid ? connectionId : null,
      signature_valid: true,
      processed: false,
      redacted_payload: { received_bytes: rawBody.length },
    });
  } catch {
    // Duplicate event replay (`23505`) must still return 200 ACK
  }

  // Server-verified PayGlocal/gateway activation payment settlement
  const rawStatus = String(payloadObj.status ?? payloadObj.event ?? '');
  const refId = String(payloadObj.merchantTxnId ?? payloadObj.reference_id ?? payloadObj.gid ?? '').trim();
  const isPaid =
    provider === 'payglocal'
      ? mapPayGlocalStatus(rawStatus) === 'paid'
      : ['paid', 'captured', 'success', 'succeeded', 'payment.captured', 'checkout.session.completed'].includes(
          rawStatus.toLowerCase()
        );

  if (refId && isPaid) {
    const { data: intent } = await admin
      .from('platform_payment_intents')
      .select('id, tenant_id, platform_invoice_id, purpose, plan_id, billing_interval, amount_minor, currency, status, is_activation_payment')
      .or(`idempotency_key.eq.${refId},provider_reference_id.eq.${refId}`)
      .maybeSingle();

    if (intent && intent.status !== 'paid') {
      await admin
        .from('platform_payment_intents')
        .update({
          status: 'paid',
          amount_paid_minor: intent.amount_minor,
          provider_reference_id: String(payloadObj.gid ?? refId),
          updated_at: new Date().toISOString(),
        })
        .eq('id', intent.id);

      if (intent.platform_invoice_id) {
        await admin.from('platform_invoices').update({ status: 'paid' }).eq('id', intent.platform_invoice_id);
        await admin.from('platform_payments').insert({
          platform_invoice_id: intent.platform_invoice_id,
          tenant_id: intent.tenant_id,
          amount_minor: intent.amount_minor,
          currency: intent.currency,
          provider_reference: String(payloadObj.gid ?? refId),
        });
      }

      const amountLabel = `${intent.currency} ${(Number(intent.amount_minor) / 100).toFixed(2)}`;
      if (intent.is_activation_payment) {
        await activateTenantAfterVerifiedPayment({
          tenantId: intent.tenant_id,
          planId: intent.plan_id,
          billingInterval: intent.billing_interval ?? 'monthly',
          source: 'verified_gateway_webhook',
          referenceNote: `${provider}:${String(payloadObj.gid ?? refId)}`,
          amountLabel,
        });
      } else if (intent.purpose === 'subscription' && intent.plan_id) {
        await activateTenantAfterVerifiedPayment({
          tenantId: intent.tenant_id,
          planId: intent.plan_id,
          billingInterval: intent.billing_interval ?? 'monthly',
          source: 'verified_gateway_webhook',
          referenceNote: `${provider}:${String(payloadObj.gid ?? refId)}`,
          isUpgrade: true,
          amountLabel,
        });
      }
    }
  }

  return NextResponse.json({ ok: true, accepted: true, scope: 'platform', provider, connectionId }, { status: 200 });
}
