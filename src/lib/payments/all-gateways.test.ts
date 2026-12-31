import crypto from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import {
  validateStripeKeyPrefix,
  verifyStripeWebhookSignature,
} from './stripe';
import { PayPalAdapter } from './paypal';
import { maskAccountNumber } from './offline-methods';
import { ALL_PAYMENT_PROVIDERS, GATEWAY_REGISTRY } from './registry';

describe('All 9 Payment Gateways Registry & Adapters', () => {
  it('registers all 9 requested providers with accurate offline/online flags', () => {
    expect(ALL_PAYMENT_PROVIDERS).toEqual([
      'razorpay',
      'cashfree',
      'payu',
      'payglocal',
      'stripe',
      'paypal',
      'upi_qr',
      'bank_transfer',
      'cash',
    ]);
    expect(GATEWAY_REGISTRY.upi_qr.isOffline).toBe(true);
    expect(GATEWAY_REGISTRY.payglocal.requiresWebhook).toBe(true);
    expect(GATEWAY_REGISTRY.bank_transfer.isOffline).toBe(true);
    expect(GATEWAY_REGISTRY.cash.isOffline).toBe(true);
    expect(GATEWAY_REGISTRY.stripe.requiresWebhook).toBe(true);
    expect(GATEWAY_REGISTRY.paypal.market).toBe('international');
  });

  it('verifies Stripe-Signature HMAC-SHA256 with replay tolerance and key-prefix hygiene', () => {
    const secret = 'whsec_test_12345';
    const rawBody = '{"id":"evt_1","type":"checkout.session.completed"}';
    const now = 1_700_000_000;
    const sigHex = crypto.createHmac('sha256', secret).update(`${now}.${rawBody}`, 'utf8').digest('hex');
    const header = `t=${now},v1=${sigHex}`;

    expect(verifyStripeWebhookSignature(rawBody, header, secret, 300, now + 30)).toBe(true);
    expect(verifyStripeWebhookSignature(rawBody, header, secret, 300, now + 600)).toBe(false); // expired replay
    expect(verifyStripeWebhookSignature(rawBody + ' ', header, secret, 300, now)).toBe(false); // tampered

    expect(validateStripeKeyPrefix('sk_test_abc', 'sandbox')).toBe(true);
    expect(validateStripeKeyPrefix('sk_live_abc', 'sandbox')).toBe(false);
    expect(validateStripeKeyPrefix('sk_live_abc', 'live')).toBe(true);
  });

  it('supports PayPal OAuth + Orders v2 createOrder on sandbox host', async () => {
    const mockFetch = vi
      .fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ access_token: 'tok_abc' }), { status: 200 }))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            id: 'ORDER-123',
            status: 'CREATED',
            links: [{ rel: 'approve', href: 'https://www.sandbox.paypal.com/checkoutnow?token=ORDER-123' }],
          }),
          { status: 201 }
        )
      );

    const adapter = new PayPalAdapter(
      { clientId: 'cid', clientSecret: 'csec', webhookId: 'wh1', environment: 'sandbox' },
      mockFetch as typeof fetch
    );
    const order = await adapter.createOrder({
      amountMinor: 2500,
      currency: 'USD',
      referenceId: 'ref-1',
      description: 'BizVoxa Plan',
      returnUrl: 'https://app.test/ok',
      cancelUrl: 'https://app.test/cancel',
      idempotencyKey: 'idem-paypal-1',
    });
    expect(order.orderId).toBe('ORDER-123');
    expect(order.approvalUrl).toContain('sandbox.paypal.com');
  });

  it('masks bank account numbers cleanly keeping only last 4 digits', () => {
    expect(maskAccountNumber('123456789012')).toBe('••••••••9012');
    expect(maskAccountNumber('123')).toBe('••••');
  });
});
