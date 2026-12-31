import crypto from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import {
  StripeAdapter,
  StripeApiError,
  validateStripeKeyPrefix,
  validateStripePublishableKeyPrefix,
  verifyStripeWebhookSignature,
} from './stripe';
import {
  createRealCheckoutSession,
  testGatewayConnection,
  validateGatewayConfiguration,
  type DecryptedConnectionRow,
} from './checkout-engine';
import { encrypt } from '@/lib/whatsapp/encryption';
import { PayPalAdapter } from './paypal';
import { CashfreeAdapter } from './cashfree';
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

  it('captures Stripe API error payloads, flags charges_enabled=false, and returns 422 instead of 502', async () => {
    process.env.ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
    expect(validateStripePublishableKeyPrefix('pk_live_123', 'live')).toBe(true);
    expect(validateStripePublishableKeyPrefix('pk_test_123', 'live')).toBe(false);

    const mix = validateGatewayConfiguration({
      provider: 'stripe',
      environment: 'live',
      keyId: 'pk_test_123',
      keySecret: 'sk_live_123456',
      webhookSecret: 'bad_prefix',
      publicConfig: {},
    });
    expect(mix.valid).toBe(false);
    expect(mix.issues[0]).toMatch(/pk_live_/);
    expect(mix.warnings[0]).toMatch(/whsec_/);

    const stripeCrossBorderFetch = vi.fn().mockImplementation(async () =>
      new Response(
        JSON.stringify({
          error: {
            type: 'invalid_request_error',
            message: "This account isn't enabled to make cross border transactions.",
          },
        }),
        { status: 400, headers: { 'content-type': 'application/json' } }
      )
    );
    const adapter = new StripeAdapter(
      { secretKey: 'sk_live_fake123', webhookSecret: 'whsec_123', environment: 'live' },
      stripeCrossBorderFetch as unknown as typeof fetch
    );
    await expect(
      adapter.createCheckoutSession({
        amountMinor: 1900,
        currency: 'USD',
        productName: 'Starter Monthly',
        referenceId: 'BVX-STR-1',
        successUrl: 'https://bizvoxa.top/payments/result/tok',
        cancelUrl: 'https://bizvoxa.top/onboarding/activate',
        idempotencyKey: 'idem-str-1',
      })
    ).rejects.toBeInstanceOf(StripeApiError);

    const conn: DecryptedConnectionRow = {
      id: '22222222-2222-4222-8222-222222222222',
      provider: 'stripe',
      environment: 'live',
      display_label: 'Stripe Live',
      key_id_enc: encrypt('pk_live_abc'),
      key_secret_enc: encrypt('sk_live_abc'),
      webhook_secret_enc: '',
      public_config: {},
      is_active: true,
    };
    await expect(
      createRealCheckoutSession({
        conn,
        referenceId: 'BVX-STR-2',
        amountMinor: 1900,
        currency: 'USD',
        description: 'Starter Monthly',
        customerName: 'Demo',
        callbackUrl: 'https://bizvoxa.top/payments/result/tok',
        cancelUrl: 'https://bizvoxa.top/onboarding/activate',
        idempotencyKey: 'idem-str-2',
        fetchImpl: stripeCrossBorderFetch as unknown as typeof fetch,
      })
    ).rejects.toMatchObject({ code: 'CURRENCY_UNSUPPORTED', httpStatus: 422 });

    const disabledAcctFetch = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          country: 'IN',
          default_currency: 'inr',
          charges_enabled: false,
          payouts_enabled: false,
          details_submitted: true,
          capabilities: { transfers: 'inactive' },
        }),
        { status: 200 }
      )
    );
    const healthBad = await testGatewayConnection(conn, disabledAcctFetch as unknown as typeof fetch);
    expect(healthBad.ok).toBe(false);
    expect(healthBad.healthStatus).toBe('configuration_invalid');
    expect(healthBad.code).toBe('CHARGES_DISABLED');

    const readyAcctFetch = vi.fn().mockImplementation(async () =>
      new Response(
        JSON.stringify({
          country: 'IN',
          default_currency: 'inr',
          charges_enabled: true,
          payouts_enabled: true,
          details_submitted: true,
          capabilities: { card_payments: 'active' },
        }),
        { status: 200 }
      )
    );
    const healthNoWh = await testGatewayConnection(conn, readyAcctFetch as unknown as typeof fetch);
    expect(healthNoWh.ok).toBe(true);
    expect(healthNoWh.healthStatus).toBe('connected');
    expect(healthNoWh.code).toBe('CONNECTED_NO_WEBHOOK');

    const healthFull = await testGatewayConnection(
      { ...conn, webhook_secret_enc: encrypt('whsec_live_123456') },
      readyAcctFetch as unknown as typeof fetch
    );
    expect(healthFull.ok).toBe(true);
    expect(healthFull.healthStatus).toBe('operational');
  });

  it('parses Cashfree currency-not-enabled HTTP 400 as 422 CURRENCY_UNSUPPORTED and creates INR link cleanly', async () => {
    process.env.ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
    const usdFailFetch = vi.fn().mockImplementation(async () =>
      new Response(
        JSON.stringify({ code: 'link_post_failed', message: 'Currency USD is not enabled', type: 'invalid_request_error' }),
        { status: 400, headers: { 'content-type': 'application/json' } }
      )
    );
    const cfConn: DecryptedConnectionRow = {
      id: '33333333-3333-4333-8333-333333333333',
      provider: 'cashfree',
      environment: 'sandbox',
      display_label: 'Cashfree Sandbox',
      key_id_enc: encrypt('cf_test_client_id'),
      key_secret_enc: encrypt('cf_test_client_secret'),
      webhook_secret_enc: '',
      public_config: {},
      is_active: true,
    };
    await expect(
      createRealCheckoutSession({
        conn: cfConn,
        referenceId: 'BVX-CF-USD',
        amountMinor: 1900,
        currency: 'USD',
        description: 'Starter Monthly',
        customerName: 'Demo',
        callbackUrl: 'http://127.0.0.1:3000/payments/result/tok',
        cancelUrl: 'http://127.0.0.1:3000/onboarding/activate',
        idempotencyKey: 'idem-cf-usd',
        fetchImpl: usdFailFetch as unknown as typeof fetch,
      })
    ).rejects.toMatchObject({ code: 'CURRENCY_UNSUPPORTED', httpStatus: 422 });

    const inrOkFetch = vi.fn().mockImplementation(async () =>
      new Response(
        JSON.stringify({ link_id: 'BVX-CF-INR', link_status: 'ACTIVE', link_url: 'https://sandbox.cashfree.com/pg/links/BVX-CF-INR' }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    );
    const cfAdapter = new CashfreeAdapter(
      { clientId: 'cf_id', clientSecret: 'cf_sec', webhookSecret: '', environment: 'sandbox' },
      inrOkFetch as unknown as typeof fetch
    );
    const link = await cfAdapter.createPaymentLink({
      linkId: 'BVX-CF-INR',
      amountMinor: 99900,
      currency: 'INR',
      purpose: 'Starter Monthly',
      customerName: 'Demo',
      customerPhone: '9999999999',
    });
    expect(link.shortUrl).toContain('sandbox.cashfree.com');
  });
});
