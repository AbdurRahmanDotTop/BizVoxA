import crypto from 'node:crypto';
import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { verifyCashfreeSignature, verifyHmacHexSignature } from '@/lib/payments/adapter';
import { verifyStripeWebhookSignature } from '@/lib/payments/stripe';
import { createServiceClient } from '@/lib/supabase/service';
import { decrypt } from '@/lib/whatsapp/encryption';

/**
 * INDEPENDENT Platform (Super Admin / BizVoxa SaaS) Payment Webhook Ingress.
 * Strictly isolated from tenant customer webhooks (`/api/webhooks/payments/*`).
 * Always verifies exact raw bytes before JSON parsing and fails closed on invalid sigs.
 */
export async function POST(
  request: NextRequest,
  context: { params: Promise<{ provider: string; connectionId: string }> }
) {
  const { provider, connectionId } = await context.params;
  if (provider === 'bank_transfer' || provider === 'cash') {
    return NextResponse.json({ error: 'Offline methods do not accept automated webhooks.' }, { status: 400 });
  }
  if (!['razorpay', 'cashfree', 'payu', 'stripe', 'paypal'].includes(provider)) {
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
  } else {
    valid = verifyHmacHexSignature(rawBody, request.headers.get(`x-${provider}-signature`) ?? '', webhookSecret);
  }

  if (!valid) return NextResponse.json({ error: 'Invalid platform webhook signature' }, { status: 401 });

  const eventId =
    request.headers.get('x-razorpay-event-id') ??
    request.headers.get('stripe-event-id') ??
    request.headers.get('x-webhook-id') ??
    `${connectionId}:${crypto.createHash('sha256').update(rawBody).digest('hex')}`;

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
    // Duplicate event replay (`23505`) or transient log error must not break ACK
  }

  return NextResponse.json({ ok: true, accepted: true, scope: 'platform', provider, connectionId }, { status: 200 });
}
