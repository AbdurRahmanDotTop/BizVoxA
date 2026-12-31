/**
 * Stripe Payment Adapter (Global + Eligible India Export/Cross-Border Accounts).
 *
 * Security & Compliance Notes:
 * - Verifies `Stripe-Signature` header (`t=...,v1=...`) using timing-safe HMAC-SHA256
 *   over `${timestamp}.${rawBody}` with replay-window enforcement (default 300s).
 * - Enforces key-prefix hygiene (`sk_test_` in sandbox, `sk_live_` in live).
 * - India eligibility note: Stripe India availability is invite/export-restricted
 *   and merchants must pass Stripe KYC & RBI cross-border compliance directly.
 */

import crypto from 'node:crypto';
import type { PaymentProviderAdapter } from './adapter';

export interface StripeCredentials {
  secretKey: string;
  webhookSecret: string;
  environment: 'sandbox' | 'live';
}

export function verifyStripeWebhookSignature(
  rawBody: string,
  signatureHeader: string,
  webhookSecret: string,
  toleranceSeconds = 300,
  nowUnixSec = Math.floor(Date.now() / 1000)
): boolean {
  if (!rawBody || !signatureHeader || !webhookSecret) return false;
  const parts = signatureHeader.split(',').map((p) => p.trim());
  const tPart = parts.find((p) => p.startsWith('t='));
  const v1Parts = parts.filter((p) => p.startsWith('v1=')).map((p) => p.slice(3));
  if (!tPart || v1Parts.length === 0) return false;

  const timestamp = Number(tPart.slice(2));
  if (!Number.isFinite(timestamp)) return false;
  if (toleranceSeconds > 0 && Math.abs(nowUnixSec - timestamp) > toleranceSeconds) {
    return false; // Replay protection window exceeded
  }

  const signedPayload = `${timestamp}.${rawBody}`;
  const expected = crypto.createHmac('sha256', webhookSecret).update(signedPayload, 'utf8').digest('hex');
  const expectedBuf = Buffer.from(expected, 'utf8');

  return v1Parts.some((sig) => {
    const receivedBuf = Buffer.from(sig.toLowerCase(), 'utf8');
    return receivedBuf.length === expectedBuf.length && crypto.timingSafeEqual(receivedBuf, expectedBuf);
  });
}

export function validateStripeKeyPrefix(secretKey: string, environment: 'sandbox' | 'live'): boolean {
  if (environment === 'sandbox') return secretKey.startsWith('sk_test_') || secretKey.startsWith('rk_test_');
  return secretKey.startsWith('sk_live_') || secretKey.startsWith('rk_live_');
}

export class StripeAdapter implements PaymentProviderAdapter {
  readonly provider = 'stripe' as const;
  readonly capabilities = {
    paymentLinks: true,
    dynamicQr: false,
    partialPayments: false,
    refunds: true,
    cancelLink: true,
  } as const;

  private readonly baseUrl = 'https://api.stripe.com/v1';

  constructor(
    private readonly creds: StripeCredentials,
    private readonly fetchImpl: typeof fetch = fetch
  ) {}

  verifyWebhookSignature(rawBody: string, signature: string, webhookSecret: string): boolean {
    return verifyStripeWebhookSignature(rawBody, signature, webhookSecret);
  }

  async createCheckoutSession(input: {
    amountMinor: number;
    currency: string;
    productName: string;
    referenceId: string;
    successUrl: string;
    cancelUrl: string;
    customerEmail?: string;
    idempotencyKey: string;
  }): Promise<{ sessionId: string; url: string; status: string }> {
    const body = new URLSearchParams({
      mode: 'payment',
      'line_items[0][quantity]': '1',
      'line_items[0][price_data][currency]': input.currency.toLowerCase(),
      'line_items[0][price_data][unit_amount]': String(input.amountMinor),
      'line_items[0][price_data][product_data][name]': input.productName,
      client_reference_id: input.referenceId,
      success_url: input.successUrl,
      cancel_url: input.cancelUrl,
      ...(input.customerEmail ? { customer_email: input.customerEmail } : {}),
    });

    const res = await this.fetchImpl(`${this.baseUrl}/checkout/sessions`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${this.creds.secretKey}`,
        'content-type': 'application/x-www-form-urlencoded',
        'idempotency-key': input.idempotencyKey,
      },
      body: body.toString(),
    });
    if (!res.ok) throw new Error(`Stripe createCheckoutSession failed with HTTP ${res.status}`);
    const data = (await res.json()) as { id: string; url: string; payment_status: string };
    return { sessionId: data.id, url: data.url, status: data.payment_status };
  }

  async fetchSessionStatus(sessionId: string): Promise<{
    status: string;
    amountMinor: number;
    currency: string;
    referenceId: string | null;
  }> {
    const res = await this.fetchImpl(`${this.baseUrl}/checkout/sessions/${encodeURIComponent(sessionId)}`, {
      headers: { authorization: `Bearer ${this.creds.secretKey}` },
    });
    if (!res.ok) throw new Error(`Stripe fetchSessionStatus failed with HTTP ${res.status}`);
    const data = (await res.json()) as {
      payment_status: string;
      amount_total: number;
      currency: string;
      client_reference_id: string | null;
    };
    return {
      status: data.payment_status,
      amountMinor: data.amount_total ?? 0,
      currency: (data.currency ?? 'USD').toUpperCase(),
      referenceId: data.client_reference_id ?? null,
    };
  }

  async createRefund(paymentIntentId: string, amountMinor?: number): Promise<{ refundId: string; status: string }> {
    const body = new URLSearchParams({ payment_intent: paymentIntentId });
    if (amountMinor !== undefined) body.set('amount', String(amountMinor));
    const res = await this.fetchImpl(`${this.baseUrl}/refunds`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${this.creds.secretKey}`,
        'content-type': 'application/x-www-form-urlencoded',
      },
      body: body.toString(),
    });
    if (!res.ok) throw new Error(`Stripe createRefund failed with HTTP ${res.status}`);
    const data = (await res.json()) as { id: string; status: string };
    return { refundId: data.id, status: data.status };
  }
}
