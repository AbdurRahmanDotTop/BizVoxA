import crypto from 'node:crypto';
import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { reconcileVerifiedPayment, verifyCashfreeSignature, verifyHmacHexSignature } from '@/lib/payments/adapter';
import { verifyStripeWebhookSignature } from '@/lib/payments/stripe';
import { mapPayGlocalStatus, verifyPayGlocalWebhook, type PayGlocalWebhookMode } from '@/lib/payments/payglocal';
import { verifyPayUReverseHash } from '@/lib/payments/payu';
import { PayPalAdapter } from '@/lib/payments/paypal';
import { verifyGatewayTransactionStatus, type DecryptedConnectionRow } from '@/lib/payments/checkout-engine';
import { activateTenantAfterVerifiedPayment } from '@/lib/activation/gate';
import { createServiceClient } from '@/lib/supabase/service';
import { decrypt } from '@/lib/whatsapp/encryption';

/**
 * INDEPENDENT Platform (Super Admin / BizVoxa SaaS) Payment Webhook Ingress.
 * Supports: razorpay | cashfree | payu | payglocal | stripe | paypal.
 * Parses nested official webhook payloads, checks signatures against raw body,
 * double-checks payment status + exact amount + currency server-side,
 * handles duplicate replays idempotently, and auto-activates tenants when verified!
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

  const isUuid = z.string().uuid().safeParse(connectionId).success;
  const admin = createServiceClient();

  let connRow: DecryptedConnectionRow | null = null;
  let webhookSecret: string | undefined;
  if (isUuid) {
    const { data: conn } = await admin
      .from('platform_payment_provider_connections')
      .select('id, provider, environment, display_label, key_id_enc, key_secret_enc, webhook_secret_enc, public_config, is_active')
      .eq('id', connectionId)
      .eq('provider', provider)
      .maybeSingle();
    if (conn?.is_active) {
      connRow = conn as DecryptedConnectionRow;
      if (conn.webhook_secret_enc) {
        try { webhookSecret = decrypt(conn.webhook_secret_enc); } catch { /* noop */ }
      }
    }
  }
  if (!webhookSecret) {
    webhookSecret = process.env[`PLATFORM_WEBHOOK_SECRET_${provider.toUpperCase()}`];
  }

  const contentType = request.headers.get('content-type') ?? '';
  let payloadObj: Record<string, unknown> = {};
  let formParams: URLSearchParams | null = null;

  if (provider === 'payu' && contentType.includes('application/x-www-form-urlencoded')) {
    formParams = new URLSearchParams(rawBody);
    payloadObj = Object.fromEntries(formParams.entries());
  } else {
    try { payloadObj = JSON.parse(rawBody) as Record<string, unknown>; } catch { /* noop */ }
  }

  let valid = false;
  if (provider === 'payu' && formParams && connRow?.key_id_enc && connRow?.key_secret_enc) {
    valid = verifyPayUReverseHash(
      {
        status: formParams.get('status') ?? '',
        txnId: formParams.get('txnid') ?? '',
        amount: formParams.get('amount') ?? '',
        productInfo: formParams.get('productinfo') ?? '',
        firstName: formParams.get('firstname') ?? '',
        email: formParams.get('email') ?? '',
        receivedHash: formParams.get('hash') ?? '',
        additionalCharges: formParams.get('additionalCharges') ?? undefined,
        udf1: formParams.get('udf1') ?? undefined,
      },
      { merchantKey: decrypt(connRow.key_id_enc), merchantSalt: decrypt(connRow.key_secret_enc) }
    );
  } else if (provider === 'paypal' && connRow?.key_id_enc && connRow?.key_secret_enc && webhookSecret) {
    const adapter = new PayPalAdapter({
      clientId: decrypt(connRow.key_id_enc),
      clientSecret: decrypt(connRow.key_secret_enc),
      webhookId: webhookSecret,
      environment: connRow.environment,
    });
    valid = await adapter.verifyWebhookSignatureRemote({
      authAlgo: request.headers.get('paypal-auth-algo') ?? '',
      certUrl: request.headers.get('paypal-cert-url') ?? '',
      transmissionId: request.headers.get('paypal-transmission-id') ?? '',
      transmissionSig: request.headers.get('paypal-transmission-sig') ?? '',
      transmissionTime: request.headers.get('paypal-transmission-time') ?? '',
      webhookEvent: payloadObj,
    }).catch(() => false);
  } else if (provider === 'payglocal') {
    const pubCfg = (connRow?.public_config ?? {}) as Record<string, unknown>;
    const pgMode: PayGlocalWebhookMode =
      pubCfg.webhookMode === 'jws' || pubCfg.webhookMode === 'hmac' ? pubCfg.webhookMode : 'auto';
    const pgPubPem = typeof pubCfg.webhookPublicKeyPem === 'string' ? pubCfg.webhookPublicKeyPem : '';
    if (!webhookSecret && !pgPubPem) {
      return NextResponse.json({ error: 'Platform PayGlocal webhook verification key/secret not configured' }, { status: 503 });
    }
    const check = verifyPayGlocalWebhook({
      rawBody,
      jwsToken: request.headers.get('x-gl-webhook-token') ?? request.headers.get('x-gl-token'),
      hmacDigest: request.headers.get('x-gl-digest'),
      webhookMode: pgMode,
      webhookPublicKeyPem: pgPubPem,
      webhookSecret,
    });
    valid = check.valid;
  } else if (!webhookSecret) {
    return NextResponse.json({ error: 'Platform webhook secret not configured' }, { status: 503 });
  } else if (provider === 'razorpay') {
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
  } else {
    valid = verifyHmacHexSignature(rawBody, request.headers.get(`x-${provider}-signature`) ?? '', webhookSecret);
  }

  if (!valid) {
    return NextResponse.json({ error: 'Invalid platform webhook signature' }, { status: 401 });
  }

  const eventId =
    request.headers.get('x-razorpay-event-id') ??
    request.headers.get('stripe-event-id') ??
    request.headers.get('x-webhook-id') ??
    String(payloadObj.id ?? payloadObj.gid ?? payloadObj.event_id ?? `${connectionId}:${crypto.createHash('sha256').update(rawBody).digest('hex')}`);

  try {
    const { error: dupErr } = await admin.from('platform_webhook_events').insert({
      provider,
      event_id: eventId,
      connection_id: isUuid ? connectionId : null,
      signature_valid: true,
      processed: false,
      redacted_payload: { received_bytes: rawBody.length, event: String(payloadObj.event ?? payloadObj.type ?? payloadObj.event_type ?? '') },
    });
    if (dupErr?.code === '23505') {
      return NextResponse.json({ ok: true, duplicate: true, provider, connectionId }, { status: 200 });
    }
  } catch { /* ignore */ }

  // Extract official nested references & statuses per gateway
  let lookupRefs: string[] = [];
  let isPaidEvent = false;
  let isFailedEvent = false;

  const rzpPayload = (payloadObj.payload ?? {}) as Record<string, { entity?: Record<string, unknown> }>;
  const dataObj = (payloadObj.data ?? {}) as Record<string, unknown>;
  const stripeObj = (dataObj.object ?? {}) as Record<string, unknown>;
  const resource = (payloadObj.resource ?? {}) as Record<string, unknown>;

  if (provider === 'razorpay') {
    const ev = String(payloadObj.event ?? '');
    isPaidEvent = ['order.paid', 'payment.captured', 'payment_link.paid'].includes(ev);
    isFailedEvent = ['payment.failed', 'payment_link.expired', 'payment_link.cancelled'].includes(ev);
    const orderEntity = rzpPayload.order?.entity;
    const payEntity = rzpPayload.payment?.entity;
    const linkEntity = rzpPayload.payment_link?.entity;
    lookupRefs = [
      orderEntity?.id,
      orderEntity?.receipt,
      payEntity?.order_id,
      linkEntity?.id,
      linkEntity?.reference_id,
    ]
      .filter((x): x is string => typeof x === 'string' && x.length > 0);
  } else if (provider === 'payglocal') {
    const mapped = mapPayGlocalStatus(String(payloadObj.status ?? ''));
    isPaidEvent = mapped === 'paid';
    isFailedEvent = ['failed', 'cancelled', 'expired'].includes(mapped);
    lookupRefs = [payloadObj.gid, payloadObj.merchantTxnId].filter((x): x is string => typeof x === 'string' && x.length > 0);
  } else if (provider === 'stripe') {
    const ev = String(payloadObj.type ?? '');
    isPaidEvent = ev === 'checkout.session.completed' && String(stripeObj.payment_status ?? '') === 'paid';
    isFailedEvent = ['checkout.session.expired', 'payment_intent.payment_failed'].includes(ev);
    lookupRefs = [stripeObj.id, stripeObj.client_reference_id].filter((x): x is string => typeof x === 'string' && x.length > 0);
  } else if (provider === 'cashfree') {
    const ev = String(payloadObj.type ?? '');
    const orderObj = (dataObj.order ?? {}) as Record<string, unknown>;
    const linkObj = (dataObj.link ?? {}) as Record<string, unknown>;
    isPaidEvent = ev === 'PAYMENT_LINK_EVENT' || String(linkObj.link_status ?? '').toUpperCase() === 'PAID' || ev === 'PAYMENT_SUCCESS_WEBHOOK';
    isFailedEvent = ['PAYMENT_FAILED_WEBHOOK', 'PAYMENT_USER_DROPPED_WEBHOOK'].includes(ev);
    lookupRefs = [linkObj.link_id, orderObj.order_id, dataObj.link_id].filter((x): x is string => typeof x === 'string' && x.length > 0);
  } else if (provider === 'paypal') {
    const ev = String(payloadObj.event_type ?? '');
    isPaidEvent = ['PAYMENT.CAPTURE.COMPLETED', 'CHECKOUT.ORDER.APPROVED'].includes(ev);
    isFailedEvent = ['PAYMENT.CAPTURE.DENIED', 'CHECKOUT.ORDER.VOIDED'].includes(ev);
    lookupRefs = [resource.id, resource.invoice_id, resource.custom_id].filter((x): x is string => typeof x === 'string' && x.length > 0);
  } else if (provider === 'payu') {
    const st = String(payloadObj.status ?? '').toLowerCase();
    isPaidEvent = st === 'success';
    isFailedEvent = ['failure', 'failed', 'cancel', 'cancelled'].includes(st);
    lookupRefs = [payloadObj.txnid, payloadObj.udf1].filter((x): x is string => typeof x === 'string' && x.length > 0);
  }

  // Find matching platform_payment_intent cleanly (also join via platform_invoices.invoice_number!)
  let intent: Record<string, unknown> | null = null;
  if (lookupRefs.length > 0) {
    const { data: directMatch } = await admin
      .from('platform_payment_intents')
      .select('*')
      .in('provider_reference_id', lookupRefs)
      .limit(1)
      .maybeSingle();
    intent = directMatch;

    if (!intent) {
      const { data: invMatch } = await admin
        .from('platform_invoices')
        .select('id')
        .in('invoice_number', lookupRefs)
        .limit(1)
        .maybeSingle();
      if (invMatch) {
        const { data: byInv } = await admin
          .from('platform_payment_intents')
          .select('*')
          .eq('platform_invoice_id', invMatch.id)
          .limit(1)
          .maybeSingle();
        intent = byInv;
      }
    }
  }

  if (intent && isPaidEvent && intent.status !== 'paid') {
    let verifiedAmount = Number(intent.amount_minor);
    let verifiedCurrency = String(intent.currency);
    let providerConfirmed = true;

    // Independent server-side Status API verification (belt & suspenders!)
    if (connRow && intent.provider_reference_id) {
      try {
        const live = await verifyGatewayTransactionStatus({
          conn: connRow,
          providerReferenceId: String(intent.provider_reference_id),
        });
        const recon = reconcileVerifiedPayment({
          intentAmountMinor: Number(intent.amount_minor),
          intentCurrency: String(intent.currency),
          intentReferenceId: 'matched',
          bookingHoldExpired: false,
          providerStatus: live.status,
          providerAmountMinor: live.amountMinor,
          providerCurrency: live.currency,
          providerReferenceId: 'matched',
        });
        if (recon.outcome !== 'matched') {
          providerConfirmed = false;
          await admin
            .from('platform_payment_intents')
            .update({
              status: recon.newStatus,
              last_error_code: recon.outcome.toUpperCase(),
              last_error_message: `Webhook reconciliation: ${recon.outcome} (provider=${live.rawStatus})`,
              updated_at: new Date().toISOString(),
            })
            .eq('id', String(intent.id));
        } else {
          verifiedAmount = live.amountMinor;
          verifiedCurrency = live.currency;
        }
      } catch {
        // Keep webhook event marked unprocessed for reconciliation retry if provider status API temporarily unreachable
        providerConfirmed = false;
      }
    }

    if (providerConfirmed) {
      const nowIso = new Date().toISOString();
      await admin
        .from('platform_payment_intents')
        .update({
          status: 'paid',
          amount_paid_minor: verifiedAmount,
          last_error_code: null,
          last_error_message: null,
          updated_at: nowIso,
        })
        .eq('id', String(intent.id));

      if (intent.platform_invoice_id) {
        await admin.from('platform_invoices').update({ status: 'paid' }).eq('id', String(intent.platform_invoice_id));
        await admin.from('platform_payments').insert({
          platform_invoice_id: String(intent.platform_invoice_id),
          tenant_id: String(intent.tenant_id),
          amount_minor: verifiedAmount,
          currency: verifiedCurrency,
          provider_reference: String(intent.provider_reference_id ?? lookupRefs[0] ?? eventId),
        });
      }

      const amountLabel = `${verifiedCurrency} ${(verifiedAmount / 100).toFixed(2)}`;
      await activateTenantAfterVerifiedPayment({
        tenantId: String(intent.tenant_id),
        planId: (intent.plan_id as string | null) ?? null,
        billingInterval: String(intent.billing_interval ?? 'monthly'),
        source: 'verified_gateway_webhook',
        referenceNote: `${provider}:${String(intent.provider_reference_id ?? eventId)}`,
        isUpgrade: !intent.is_activation_payment,
        amountLabel,
      });

      await admin
        .from('platform_webhook_events')
        .update({ processed: true })
        .eq('provider', provider)
        .eq('event_id', eventId);
    }
  } else if (intent && isFailedEvent && intent.status === 'created') {
    await admin
      .from('platform_payment_intents')
      .update({
        status: 'failed',
        last_error_code: 'DECLINED',
        last_error_message: `Webhook reported failure/expiry for ${provider}.`,
        updated_at: new Date().toISOString(),
      })
      .eq('id', String(intent.id));
    await admin
      .from('platform_webhook_events')
      .update({ processed: true })
      .eq('provider', provider)
      .eq('event_id', eventId);
  }

  return NextResponse.json({ ok: true, accepted: true, scope: 'platform', provider, connectionId }, { status: 200 });
}
