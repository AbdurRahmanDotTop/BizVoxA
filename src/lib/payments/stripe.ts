/**
 * Stripe Payment Adapter (Global + Eligible India Export/Cross-Border Accounts).
 *
 * Security & Compliance Notes:
 * - Verifies `Stripe-Signature` header (`t=...,v1=...`) using timing-safe HMAC-SHA256
 *   over `${timestamp}.${rawBody}` with replay-window enforcement (default 300s).
 * - Enforces key-prefix hygiene (`pk_test_` / `sk_test_` / `rk_test_` in sandbox,
 *   `pk_live_` / `sk_live_` / `rk_live_` in live).
 * - Captures Stripe's structured API error payload (`type`, `code`, `param`, `message`)
 *   without ever exposing secret keys or tokens.
 * - India eligibility note: Stripe India availability is invite/export-restricted
 *   and merchants must pass Stripe KYC & RBI cross-border compliance directly.
 */

import crypto from 'node:crypto';
import { ProviderHttpError, type PaymentProviderAdapter } from './adapter';

export interface StripeCredentials {
  secretKey: string;
  webhookSecret: string;
  environment: 'sandbox' | 'live';
}

export class StripeApiError extends ProviderHttpError {
  constructor(
    httpStatus: number,
    message: string,
    public readonly stripeType?: string,
    public readonly stripeCode?: string,
    public readonly stripeParam?: string
  ) {
    super('stripe', httpStatus, message, stripeCode, stripeType);
    this.name = 'StripeApiError';
  }
}

export interface StripeAccountHealth {
  country: string;
  defaultCurrency: string;
  chargesEnabled: boolean;
  payoutsEnabled: boolean;
  detailsSubmitted: boolean;
  cardPaymentsStatus: string | null;
  transfersStatus: string | null;
  disabledReason: string | null;
  currentlyDueCount: number;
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

export function validateStripePublishableKeyPrefix(publishableKey: string, environment: 'sandbox' | 'live'): boolean {
  if (environment === 'sandbox') return publishableKey.startsWith('pk_test_');
  return publishableKey.startsWith('pk_live_');
}

async function parseStripeError(res: Response, action: string): Promise<StripeApiError> {
  const raw = await res.text().catch(() => '');
  let msg = '';
  let stripeType: string | undefined;
  let stripeCode: string | undefined;
  let stripeParam: string | undefined;
  try {
    const parsed = JSON.parse(raw) as {
      error?: { message?: string; type?: string; code?: string; param?: string };
    };
    msg = parsed.error?.message ?? '';
    stripeType = parsed.error?.type;
    stripeCode = parsed.error?.code;
    stripeParam = parsed.error?.param;
  } catch {
    msg = raw.slice(0, 200);
  }
  const summary = msg
    ? `Stripe ${action} failed (HTTP ${res.status}): ${msg}`
    : `Stripe ${action} failed with HTTP ${res.status}`;
  return new StripeApiError(res.status, summary, stripeType, stripeCode, stripeParam);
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

  /** Queries Stripe `/v1/account` for live activation, capability & charge readiness. */
  async fetchAccountHealth(): Promise<StripeAccountHealth> {
    const res = await this.fetchImpl(`${this.baseUrl}/account`, {
      headers: { authorization: `Bearer ${this.creds.secretKey}` },
    });
    if (!res.ok) throw await parseStripeError(res, 'fetchAccountHealth');
    const data = (await res.json()) as {
      country?: string;
      default_currency?: string;
      charges_enabled?: boolean;
      payouts_enabled?: boolean;
      details_submitted?: boolean;
      capabilities?: Record<string, string>;
      requirements?: { disabled_reason?: string | null; currently_due?: string[] };
    };
    return {
      country: (data.country ?? '').toUpperCase(),
      defaultCurrency: (data.default_currency ?? 'USD').toUpperCase(),
      chargesEnabled: Boolean(data.charges_enabled),
      payoutsEnabled: Boolean(data.payouts_enabled),
      detailsSubmitted: Boolean(data.details_submitted),
      cardPaymentsStatus: data.capabilities?.card_payments ?? null,
      transfersStatus: data.capabilities?.transfers ?? null,
      disabledReason: data.requirements?.disabled_reason ?? null,
      currentlyDueCount: data.requirements?.currently_due?.length ?? 0,
    };
  }

  async createCheckoutSession(input: {
    amountMinor: number;
    currency: string;
    productName: string;
    referenceId: string;
    successUrl: string;
    cancelUrl: string;
    customerEmail?: string;
    metadata?: Record<string, string>;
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
      'metadata[reference_id]': input.referenceId,
      ...(input.customerEmail ? { customer_email: input.customerEmail } : {}),
    });
    if (input.metadata) {
      for (const [k, v] of Object.entries(input.metadata)) {
        if (k && v) body.set(`metadata[${k.slice(0, 40)}]`, v.slice(0, 200));
      }
    }

    const res = await this.fetchImpl(`${this.baseUrl}/checkout/sessions`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${this.creds.secretKey}`,
        'content-type': 'application/x-www-form-urlencoded',
        'idempotency-key': input.idempotencyKey,
      },
      body: body.toString(),
    });
    if (!res.ok) throw await parseStripeError(res, 'createCheckoutSession');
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
    if (!res.ok) throw await parseStripeError(res, 'fetchSessionStatus');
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
    if (!res.ok) throw await parseStripeError(res, 'createRefund');
    const data = (await res.json()) as { id: string; status: string };
    return { refundId: data.id, status: data.status };
  }
}
