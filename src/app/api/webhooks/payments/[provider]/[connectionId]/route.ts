import crypto from 'node:crypto';
import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { verifyCashfreeSignature, verifyHmacHexSignature } from '@/lib/payments/adapter';
import { verifyStripeWebhookSignature } from '@/lib/payments/stripe';
import { verifyPayGlocalWebhook, type PayGlocalWebhookMode } from '@/lib/payments/payglocal';
import { emitLog } from '@/lib/observability/redact-logger';
import { createServiceClient } from '@/lib/supabase/service';
import { decrypt } from '@/lib/whatsapp/encryption';

/**
 * Tenant-scoped payment gateway webhook ingress (PRD-P8 §P8.3, Master PRD v2).
 * Strictly isolated from Platform webhooks (`/api/webhooks/platform-payments/*`).
 * Rejects manual methods (`upi_qr`, `bank_transfer`, `cash`), reads exact raw bytes
 * BEFORE JSON parsing, verifies signature against tenant-owned encrypted webhook secret,
 * and records redacted dedup events when DB is live.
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
  let tenantPublicConfig: Record<string, unknown> = {};
  const isUuid = z.string().uuid().safeParse(connectionId).success;

  if (isUuid && process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY) {
    try {
      const admin = createServiceClient();
      const { data: conn } = await admin
        .from('payment_provider_connections')
        .select('tenant_id, webhook_secret_enc, public_config, is_active')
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
    const envKey = `PAYMENT_WEBHOOK_SECRET_${provider.toUpperCase()}`;
    webhookSecret = process.env[envKey];
  }

  const pgPubPem =
    provider === 'payglocal' && typeof tenantPublicConfig.webhookPublicKeyPem === 'string'
      ? tenantPublicConfig.webhookPublicKeyPem
      : '';

  if (!webhookSecret && !pgPubPem) {
    emitLog('warn', 'payment_webhook_secret_missing', {
      meta: { provider, connectionId },
    });
    return NextResponse.json({ error: 'Webhook verification secret not configured' }, { status: 503 });
  }

  let valid = false;
  if (provider === 'razorpay') {
    const sig = request.headers.get('x-razorpay-signature') ?? '';
    valid = verifyHmacHexSignature(rawBody, sig, webhookSecret ?? '');
  } else if (provider === 'cashfree') {
    const sig = request.headers.get('x-webhook-signature') ?? '';
    const ts = request.headers.get('x-webhook-timestamp') ?? '';
    valid = verifyCashfreeSignature(rawBody, ts, sig, webhookSecret ?? '');
  } else if (provider === 'stripe') {
    const sig = request.headers.get('stripe-signature') ?? '';
    valid = verifyStripeWebhookSignature(rawBody, sig, webhookSecret ?? '');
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
    const sig = request.headers.get(`x-${provider}-signature`) ?? '';
    valid = verifyHmacHexSignature(rawBody, sig, webhookSecret ?? '');
  }

  if (!valid) {
    emitLog('warn', 'payment_webhook_invalid_signature', {
      meta: { provider, connectionId },
    });
    return NextResponse.json({ error: 'Invalid webhook signature' }, { status: 401 });
  }

  if (process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY) {
    try {
      const admin = createServiceClient();
      const eventId =
        request.headers.get('x-razorpay-event-id') ??
        request.headers.get('stripe-event-id') ??
        request.headers.get('x-webhook-id') ??
        `${connectionId}:${crypto.createHash('sha256').update(rawBody).digest('hex')}`;
      await admin.from('payment_webhook_events').insert({
        provider,
        event_id: eventId,
        tenant_id: tenantId,
        signature_valid: true,
        processed: false,
        redacted_payload: { received_bytes: rawBody.length },
      });
    } catch {
      // Duplicate event_id (`23505`) or transient log failure must not break ACK of verified webhook
    }
  }

  return NextResponse.json({ ok: true, accepted: true, scope: 'tenant', provider, connectionId }, { status: 200 });
}
