import crypto from 'node:crypto';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { encrypt } from '@/lib/whatsapp/encryption';
import { normalizePemKey } from './payglocal';
import { RazorpayAdapter } from './razorpay';
import {
  GatewayDiagnosticError,
  createRealCheckoutSession,
  parsePayGlocalCreds,
  testGatewayConnection,
  validateGatewayConfiguration,
  type DecryptedConnectionRow,
} from './checkout-engine';

let testRsaPrivatePem = '';

beforeAll(() => {
  process.env.ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
  const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  testRsaPrivatePem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
});

function makeConn(overrides: Partial<DecryptedConnectionRow> & { keyId?: string; keySecret?: string; whSecret?: string }): DecryptedConnectionRow {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    provider: overrides.provider ?? 'razorpay',
    environment: overrides.environment ?? 'sandbox',
    display_label: overrides.display_label ?? 'Test Gateway',
    key_id_enc: overrides.keyId !== undefined ? (overrides.keyId ? encrypt(overrides.keyId) : '') : '',
    key_secret_enc: overrides.keySecret !== undefined ? (overrides.keySecret ? encrypt(overrides.keySecret) : '') : '',
    webhook_secret_enc: overrides.whSecret !== undefined ? (overrides.whSecret ? encrypt(overrides.whSecret) : '') : '',
    public_config: overrides.public_config ?? {},
    is_active: overrides.is_active ?? true,
  };
}

describe('checkout-engine credential validation & diagnostics', () => {
  it('normalizes escaped newlines and detects invalid PayGlocal short secrets', () => {
    const escaped = testRsaPrivatePem.replace(/\n/g, '\\n');
    expect(normalizePemKey(escaped)).toContain('\n');

    const bad = parsePayGlocalCreds({
      rawKeyId: 'just-a-16char-id',
      rawSecret: 'short-api-secret',
      webhookSecret: 'whsec_test',
      publicConfig: {},
      environment: 'live',
    });
    expect(bad.issues.length).toBeGreaterThanOrEqual(2);
    expect(bad.issues.join(' ')).toMatch(/Key ID|Private Key/i);

    const good = parsePayGlocalCreds({
      rawKeyId: 'mid123::kid456',
      rawSecret: escaped,
      webhookSecret: 'whsec_test',
      publicConfig: {},
      environment: 'sandbox',
    });
    expect(good.issues).toEqual([]);
    expect(good.merchantId).toBe('mid123');
    expect(good.keyId).toBe('kid456');
  });

  it('catches Razorpay & Stripe sandbox/live key prefix mismatches', () => {
    const rzpMismatch = validateGatewayConfiguration({
      provider: 'razorpay',
      environment: 'live',
      keyId: 'rzp_test_123456',
      keySecret: 'secret123456789',
      webhookSecret: 'wh_12345',
      publicConfig: {},
    });
    expect(rzpMismatch.valid).toBe(false);
    expect(rzpMismatch.issues[0]).toMatch(/rzp_live_/);

    const stripeMismatch = validateGatewayConfiguration({
      provider: 'stripe',
      environment: 'sandbox',
      keyId: 'pk_test_123',
      keySecret: 'sk_live_abc',
      webhookSecret: 'whsec_123',
      publicConfig: {},
    });
    expect(stripeMismatch.valid).toBe(false);
    expect(stripeMismatch.issues[0]).toMatch(/sk_test_/);
  });

  it('creates real PayGlocal redirect session and blocks invalid PayGlocal config cleanly', async () => {
    const invalidConn = makeConn({
      provider: 'payglocal',
      environment: 'live',
      keyId: 'onlymid123456789',
      keySecret: 'not-a-pem-secret',
      whSecret: 'wh_12345678',
    });
    await expect(
      createRealCheckoutSession({
        conn: invalidConn,
        referenceId: 'BVX-ACT-2026-TEST01',
        amountMinor: 1900,
        currency: 'USD',
        description: 'Starter Monthly',
        customerName: 'Demo Co',
        callbackUrl: 'https://bizvoxa.top/payments/result/tok',
        cancelUrl: 'https://bizvoxa.top/onboarding/activate',
        idempotencyKey: 'idem-1',
      })
    ).rejects.toMatchObject({ code: 'CONFIGURATION_INVALID' });

    const mockFetch = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          gid: 'gl-abc123',
          status: 'SENT_FOR_COLLECTION',
          data: { redirectUrl: 'https://pay.uat.payglocal.in/checkout/gl-abc123', statusUrl: 'https://api.uat.payglocal.in/status/gl-abc123' },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    );
    const validConn = makeConn({
      provider: 'payglocal',
      environment: 'sandbox',
      keyId: 'mid1::kid1',
      keySecret: testRsaPrivatePem,
      whSecret: 'wh_secret_123456',
      public_config: { merchantId: 'mid1', keyId: 'kid1' },
    });
    const session = await createRealCheckoutSession({
      conn: validConn,
      referenceId: 'BVX-ACT-2026-TEST02',
      amountMinor: 1900,
      currency: 'USD',
      description: 'Starter Monthly',
      customerName: 'Demo Co',
      callbackUrl: 'https://bizvoxa.top/payments/result/tok2',
      cancelUrl: 'https://bizvoxa.top/onboarding/activate',
      idempotencyKey: 'idem-2',
      fetchImpl: mockFetch as unknown as typeof fetch,
    });
    expect(session.checkoutMode).toBe('redirect');
    expect(session.providerReferenceId).toBe('gl-abc123');
    expect(session.checkoutUrl).toBe('https://pay.uat.payglocal.in/checkout/gl-abc123');
  });

  it('creates real Razorpay Order modal payload without exposing keySecret & verifies Checkout signature', async () => {
    const mockFetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ id: 'order_Test123', amount: 99900, currency: 'INR', status: 'created' }), { status: 200 })
    );
    const conn = makeConn({
      provider: 'razorpay',
      environment: 'sandbox',
      keyId: 'rzp_test_ABC123',
      keySecret: 'super_secret_rzp_key',
      whSecret: 'wh_secret_rzp',
    });
    const session = await createRealCheckoutSession({
      conn,
      referenceId: 'BVX-ACT-2026-RZP01',
      amountMinor: 99900,
      currency: 'INR',
      description: 'Starter Monthly',
      customerName: 'Priya',
      callbackUrl: 'https://bizvoxa.top/payments/result/tok',
      cancelUrl: 'https://bizvoxa.top/onboarding/activate',
      idempotencyKey: 'idem-rzp',
      fetchImpl: mockFetch as unknown as typeof fetch,
    });
    expect(session.checkoutMode).toBe('razorpay_modal');
    expect(session.providerReferenceId).toBe('order_Test123');
    expect(session.gatewayPayloadMeta.razorpayKeyId).toBe('rzp_test_ABC123');
    expect(JSON.stringify(session.gatewayPayloadMeta)).not.toContain('super_secret_rzp_key');

    const adapter = new RazorpayAdapter({ keyId: 'rzp_test_ABC123', keySecret: 'super_secret_rzp_key', webhookSecret: 'wh' });
    const sig = crypto.createHmac('sha256', 'super_secret_rzp_key').update('order_Test123|pay_999').digest('hex');
    expect(adapter.verifyCheckoutSignature('order_Test123', 'pay_999', sig)).toBe(true);
    expect(adapter.verifyCheckoutSignature('order_Test123', 'pay_999', 'bad_sig')).toBe(false);
  });

  it('blocks domestic INR on PayPal with CURRENCY_UNSUPPORTED diagnostic', async () => {
    const conn = makeConn({
      provider: 'paypal',
      environment: 'sandbox',
      keyId: 'pp_client',
      keySecret: 'pp_secret_1234',
      whSecret: 'pp_wh_1234',
    });
    await expect(
      createRealCheckoutSession({
        conn,
        referenceId: 'BVX-ACT-PP1',
        amountMinor: 99900,
        currency: 'INR',
        description: 'Starter',
        customerName: 'Test',
        callbackUrl: 'https://bizvoxa.top/payments/result/pp',
        cancelUrl: 'https://bizvoxa.top/onboarding/activate',
        idempotencyKey: 'idem-pp',
      })
    ).rejects.toBeInstanceOf(GatewayDiagnosticError);
  });

  it('returns real health statuses (operational / configuration_invalid) from testGatewayConnection', async () => {
    const okRzpFetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({ items: [] }), { status: 200 }));
    const rzpOk = await testGatewayConnection(
      makeConn({ provider: 'razorpay', environment: 'sandbox', keyId: 'rzp_test_1', keySecret: 'validsecret123', whSecret: 'wh_123456' }),
      okRzpFetch as unknown as typeof fetch
    );
    expect(rzpOk.healthStatus).toBe('operational');
    expect(rzpOk.ok).toBe(true);

    const authFailFetch = vi.fn().mockResolvedValue(new Response('Unauthorized', { status: 401 }));
    const rzpFail = await testGatewayConnection(
      makeConn({ provider: 'razorpay', environment: 'sandbox', keyId: 'rzp_test_1', keySecret: 'wrongsecret123', whSecret: 'wh_123456' }),
      authFailFetch as unknown as typeof fetch
    );
    expect(rzpFail.healthStatus).toBe('configuration_invalid');
    expect(rzpFail.code).toBe('AUTH_FAILED');

    const pgInvalid = await testGatewayConnection(
      makeConn({ provider: 'payglocal', environment: 'live', keyId: 'shortmid', keySecret: 'shortsecret', whSecret: 'wh' })
    );
    expect(pgInvalid.healthStatus).toBe('configuration_invalid');
    expect(pgInvalid.ok).toBe(false);
  });
});
