import { NextResponse, type NextRequest } from 'next/server';
import { verifyCashfreeSignature, verifyHmacHexSignature } from '@/lib/payments/adapter';
import { emitLog } from '@/lib/observability/redact-logger';

/**
 * Tenant-scoped payment gateway webhook ingress (PRD-P8 §P8.3).
 * ALWAYS reads exact raw bytes BEFORE JSON parsing, fails closed on missing/bad
 * signature, and NEVER trusts redirects or client claims.
 */
export async function POST(
  request: NextRequest,
  context: { params: Promise<{ provider: string; connectionId: string }> }
) {
  const { provider, connectionId } = await context.params;
  if (!['razorpay', 'cashfree', 'payu'].includes(provider)) {
    return NextResponse.json({ error: 'Unsupported provider' }, { status: 404 });
  }

  const rawBody = await request.text();
  if (!rawBody) {
    return NextResponse.json({ error: 'Empty webhook body' }, { status: 400 });
  }

  const envKey = `PAYMENT_WEBHOOK_SECRET_${provider.toUpperCase()}`;
  const webhookSecret = process.env[envKey];
  if (!webhookSecret) {
    emitLog('warn', 'payment_webhook_secret_missing', {
      meta: { provider, connectionId },
    });
    return NextResponse.json({ error: 'Webhook verification secret not configured' }, { status: 503 });
  }

  let valid = false;
  if (provider === 'razorpay') {
    const sig = request.headers.get('x-razorpay-signature') ?? '';
    valid = verifyHmacHexSignature(rawBody, sig, webhookSecret);
  } else if (provider === 'cashfree') {
    const sig = request.headers.get('x-webhook-signature') ?? '';
    const ts = request.headers.get('x-webhook-timestamp') ?? '';
    valid = verifyCashfreeSignature(rawBody, ts, sig, webhookSecret);
  } else {
    const sig = request.headers.get('x-payu-signature') ?? '';
    valid = verifyHmacHexSignature(rawBody, sig, webhookSecret);
  }

  if (!valid) {
    emitLog('warn', 'payment_webhook_invalid_signature', {
      meta: { provider, connectionId },
    });
    return NextResponse.json({ error: 'Invalid webhook signature' }, { status: 401 });
  }

  return NextResponse.json({ ok: true, accepted: true, provider, connectionId }, { status: 200 });
}
