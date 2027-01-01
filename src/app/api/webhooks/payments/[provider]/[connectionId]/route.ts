import crypto from 'node:crypto';
import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { verifyCashfreeSignature, verifyHmacHexSignature } from '@/lib/payments/adapter';
import { verifyStripeWebhookSignature } from '@/lib/payments/stripe';
import { mapPayGlocalStatus, verifyPayGlocalWebhook, type PayGlocalWebhookMode } from '@/lib/payments/payglocal';
import { verifyPayUReverseHash } from '@/lib/payments/payu';
import { PayPalAdapter } from '@/lib/payments/paypal';
import { type DecryptedConnectionRow } from '@/lib/payments/checkout-engine';
import { reconcileAndSettleTenantIntent, type TenantIntentSettlementInput } from '@/lib/payments/tenant-settlement';
import { emitLog } from '@/lib/observability/redact-logger';
import { createServiceClient } from '@/lib/supabase/service';
import { decrypt } from '@/lib/whatsapp/encryption';

/**
 * Tenant-scoped payment gateway webhook ingress (System B — FULL settlement parity).
 * Strictly isolated from Platform webhooks (`/api/webhooks/platform-payments/*`) AND
 * strictly scoped to `(conn.tenant_id, conn.id)` so Tenant A can NEVER settle Tenant B's intents.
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
    return NextResponse.json({ error: 'Unsupported provider' }, { status: 404 });
  }

  const rawBody = await request.text();
  if (!rawBody) {
    return NextResponse.json({ error: 'Empty webhook body' }, { status: 400 });
  }

  let webhookSecret: string | undefined;
  let tenantId: string | null = null;
  let connRow: DecryptedConnectionRow | null = null;
  let tenantPublicConfig: Record<string, unknown> = {};
  const isUuid = z.string().uuid().safeParse(connectionId).success;
  const hasDb = Boolean(process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY);

  if (isUuid && hasDb) {
    try {
      const admin = createServiceClient();
      const { data: conn } = await admin
        .from('payment_provider_connections')
        .select('id, tenant_id, provider, environment, display_label, key_id_enc, key_secret_enc, webhook_secret_enc, public_config, is_active')
        .eq('id', connectionId)
        .eq('provider', provider)
        .maybeSingle();

      if (!conn || !conn.is_active) {
        emitLog('warn', 'payment_webhook_connection_inactive_or_missing', {
          meta: { provider, connectionId },
        });
        return NextResponse.json({ error: 'Payment webhook connection not found or inactive' }, { status: 404 });
      }

      tenantId = conn.tenant_id;
      connRow = conn as DecryptedConnectionRow;
      tenantPublicConfig = (conn.public_config ?? {}) as Record<string, unknown>;
      if (conn.webhook_secret_enc) {
        webhookSecret = decrypt(conn.webhook_secret_enc);
      }
    } catch (err) {
      emitLog('warn', 'payment_webhook_connection_lookup_failed', {
        error_code: err instanceof Error ? err.message : 'lookup_error',
        meta: { provider, connectionId },
      });
      return NextResponse.json({ error: 'Could not verify webhook connection' }, { status: 503 });
    }
  } else if (!webhookSecret) {
    webhookSecret = process.env[`PAYMENT_WEBHOOK_SECRET_${provider.toUpperCase()}`];
  }

  const contentType = request.headers.get('content-type') ?? '';
  let payloadObj: Record<string, unknown> = {};
  let formParams: URLSearchParams | null = null;
  if (provider === 'payu' && contentType.includes('application/x-www-form-urlencoded')) {
    formParams = new URLSearchParams(rawBody);
    payloadObj = Object.fromEntries(formParams.entries());
  } else {
    try { payloadObj = JSON.parse(rawBody) as Record<string, unknown>; } catch { /* raw payload kept */ }
  }

  const pgPubPem =
    provider === 'payglocal' && typeof tenantPublicConfig.webhookPublicKeyPem === 'string'
      ? tenantPublicConfig.webhookPublicKeyPem
      : '';

  if (!webhookSecret && !pgPubPem && !(provider === 'payu' && formParams && connRow?.key_id_enc)) {
    emitLog('warn', 'payment_webhook_secret_missing', { meta: { provider, connectionId } });
    return NextResponse.json({ error: 'Webhook verification secret not configured' }, { status: 503 });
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
    valid = await adapter
      .verifyWebhookSignatureRemote({
        authAlgo: request.headers.get('paypal-auth-algo') ?? '',
        certUrl: request.headers.get('paypal-cert-url') ?? '',
        transmissionId: request.headers.get('paypal-transmission-id') ?? '',
        transmissionSig: request.headers.get('paypal-transmission-sig') ?? '',
        transmissionTime: request.headers.get('paypal-transmission-time') ?? '',
        webhookEvent: payloadObj,
      })
      .catch(() => false);
  } else if (provider === 'razorpay') {
    valid = verifyHmacHexSignature(rawBody, request.headers.get('x-razorpay-signature') ?? '', webhookSecret ?? '');
  } else if (provider === 'cashfree') {
    valid = verifyCashfreeSignature(
      rawBody,
      request.headers.get('x-webhook-timestamp') ?? '',
      request.headers.get('x-webhook-signature') ?? '',
      webhookSecret ?? ''
    );
  } else if (provider === 'stripe') {
    valid = verifyStripeWebhookSignature(rawBody, request.headers.get('stripe-signature') ?? '', webhookSecret ?? '');
  } else if (provider === 'payglocal') {
    const pgMode: PayGlocalWebhookMode =
      tenantPublicConfig.webhookMode === 'jws' || tenantPublicConfig.webhookMode === 'hmac'
        ? tenantPublicConfig.webhookMode
        : 'auto';
    valid = verifyPayGlocalWebhook({
      rawBody,
      jwsToken: request.headers.get('x-gl-webhook-token') ?? request.headers.get('x-gl-token'),
      hmacDigest: request.headers.get('x-gl-digest'),
      webhookMode: pgMode,
      webhookPublicKeyPem: pgPubPem,
      webhookSecret,
    }).valid;
  } else {
    valid = verifyHmacHexSignature(rawBody, request.headers.get(`x-${provider}-signature`) ?? '', webhookSecret ?? '');
  }

  if (!valid) {
    emitLog('warn', 'payment_webhook_invalid_signature', { meta: { provider, connectionId } });
    return NextResponse.json({ error: 'Invalid webhook signature' }, { status: 401 });
  }

  let settledOutcome: string | null = null;

  if (hasDb && tenantId && connRow) {
    const admin = createServiceClient();
    const eventId =
      request.headers.get('x-razorpay-event-id') ??
      request.headers.get('stripe-event-id') ??
      request.headers.get('x-webhook-id') ??
      `${connectionId}:${crypto.createHash('sha256').update(rawBody).digest('hex')}`;

    try {
      const { error: dupErr } = await admin.from('payment_webhook_events').insert({
        provider,
        event_id: eventId,
        tenant_id: tenantId,
        signature_valid: true,
        processed: false,
        redacted_payload: {
          received_bytes: rawBody.length,
          event: String(payloadObj.event ?? payloadObj.type ?? payloadObj.event_type ?? ''),
        },
      });
      if (dupErr?.code === '23505') {
        return NextResponse.json({ ok: true, duplicate: true, scope: 'tenant', provider, connectionId }, { status: 200 });
      }
    } catch {
      // Transient log insert failure must not reject a verified webhook
    }

    // Parse nested official references & event intent across all 6 online gateways
    let lookupRefs: string[] = [];
    let providerPaymentIdHint: string | null = null;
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
      if (typeof payEntity?.id === 'string') providerPaymentIdHint = payEntity.id;
      lookupRefs = [orderEntity?.id, orderEntity?.receipt, payEntity?.order_id, linkEntity?.id, linkEntity?.reference_id].filter(
        (x): x is string => typeof x === 'string' && x.length > 0
      );
    } else if (provider === 'payglocal') {
      const mapped = mapPayGlocalStatus(String(payloadObj.status ?? ''));
      isPaidEvent = mapped === 'paid';
      isFailedEvent = ['failed', 'cancelled', 'expired'].includes(mapped);
      if (typeof payloadObj.gid === 'string') providerPaymentIdHint = payloadObj.gid;
      lookupRefs = [payloadObj.gid, payloadObj.merchantTxnId].filter((x): x is string => typeof x === 'string' && x.length > 0);
    } else if (provider === 'stripe') {
      const ev = String(payloadObj.type ?? '');
      isPaidEvent = ev === 'checkout.session.completed' && String(stripeObj.payment_status ?? '') === 'paid';
      isFailedEvent = ['checkout.session.expired', 'payment_intent.payment_failed'].includes(ev);
      if (typeof stripeObj.payment_intent === 'string') providerPaymentIdHint = stripeObj.payment_intent;
      lookupRefs = [stripeObj.id, stripeObj.client_reference_id].filter((x): x is string => typeof x === 'string' && x.length > 0);
    } else if (provider === 'cashfree') {
      const ev = String(payloadObj.type ?? '');
      const orderObj = (dataObj.order ?? {}) as Record<string, unknown>;
      const linkObj = (dataObj.link ?? {}) as Record<string, unknown>;
      const paymentObj = (dataObj.payment ?? {}) as Record<string, unknown>;
      if (typeof paymentObj.cf_payment_id === 'string' || typeof paymentObj.cf_payment_id === 'number') {
        providerPaymentIdHint = String(paymentObj.cf_payment_id);
      }
      isPaidEvent = ev === 'PAYMENT_LINK_EVENT' || String(linkObj.link_status ?? '').toUpperCase() === 'PAID' || ev === 'PAYMENT_SUCCESS_WEBHOOK';
      isFailedEvent = ['PAYMENT_FAILED_WEBHOOK', 'PAYMENT_USER_DROPPED_WEBHOOK'].includes(ev);
      lookupRefs = [linkObj.link_id, orderObj.order_id, dataObj.link_id].filter((x): x is string => typeof x === 'string' && x.length > 0);
    } else if (provider === 'paypal') {
      const ev = String(payloadObj.event_type ?? '');
      isPaidEvent = ['PAYMENT.CAPTURE.COMPLETED', 'CHECKOUT.ORDER.APPROVED'].includes(ev);
      isFailedEvent = ['PAYMENT.CAPTURE.DENIED', 'CHECKOUT.ORDER.VOIDED'].includes(ev);
      if (typeof resource.id === 'string') providerPaymentIdHint = resource.id;
      lookupRefs = [resource.id, resource.invoice_id, resource.custom_id].filter((x): x is string => typeof x === 'string' && x.length > 0);
    } else if (provider === 'payu') {
      const st = String(payloadObj.status ?? '').toLowerCase();
      isPaidEvent = st === 'success';
      isFailedEvent = ['failure', 'failed', 'cancel', 'cancelled'].includes(st);
      if (typeof payloadObj.mihpayid === 'string') providerPaymentIdHint = payloadObj.mihpayid;
      lookupRefs = [payloadObj.txnid, payloadObj.udf1].filter((x): x is string => typeof x === 'string' && x.length > 0);
    }

    if (lookupRefs.length > 0 && (isPaidEvent || isFailedEvent)) {
      const { data: intentRow } = await admin
        .from('payment_intents')
        .select('id, tenant_id, connection_id, purpose_type, purpose_id, amount_minor, amount_paid_minor, currency, status, provider_reference_id')
        .eq('tenant_id', tenantId)
        .eq('connection_id', connRow.id)
        .in('provider_reference_id', lookupRefs)
        .limit(1)
        .maybeSingle();

      if (intentRow) {
        if (isPaidEvent) {
          const result = await reconcileAndSettleTenantIntent({
            admin,
            intent: intentRow as TenantIntentSettlementInput,
            conn: connRow,
            providerPaymentIdHint,
          });
          settledOutcome = result.outcome;
          if (result.settled || result.outcome === 'already_settled' || result.outcome === 'disputed') {
            await admin
              .from('payment_webhook_events')
              .update({ processed: true })
              .eq('provider', provider)
              .eq('event_id', eventId);
          }
        } else if (isFailedEvent && ['created', 'pending'].includes(intentRow.status)) {
          await admin
            .from('payment_intents')
            .update({
              status: 'failed',
              last_error_code: 'DECLINED',
              last_error_message: `Webhook reported failure/expiry on ${provider}.`,
              updated_at: new Date().toISOString(),
            })
            .eq('id', intentRow.id)
            .eq('tenant_id', tenantId);
          await admin
            .from('payment_webhook_events')
            .update({ processed: true })
            .eq('provider', provider)
            .eq('event_id', eventId);
          settledOutcome = 'failed';
        }
      }
    }
  }

  return NextResponse.json(
    { ok: true, accepted: true, scope: 'tenant', provider, connectionId, outcome: settledOutcome },
    { status: 200 }
  );
}
