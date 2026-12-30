import crypto from 'node:crypto';
import { NextRequest } from 'next/server';
import { afterEach, describe, expect, it } from 'vitest';
import { POST } from './[provider]/[connectionId]/route';

describe('POST /api/webhooks/payments/[provider]/[connectionId]', () => {
  const prevRzp = process.env.PAYMENT_WEBHOOK_SECRET_RAZORPAY;
  const prevCf = process.env.PAYMENT_WEBHOOK_SECRET_CASHFREE;

  afterEach(() => {
    if (prevRzp === undefined) delete process.env.PAYMENT_WEBHOOK_SECRET_RAZORPAY;
    else process.env.PAYMENT_WEBHOOK_SECRET_RAZORPAY = prevRzp;
    if (prevCf === undefined) delete process.env.PAYMENT_WEBHOOK_SECRET_CASHFREE;
    else process.env.PAYMENT_WEBHOOK_SECRET_CASHFREE = prevCf;
  });

  it('fails closed (503) when webhook secret is not configured', async () => {
    delete process.env.PAYMENT_WEBHOOK_SECRET_RAZORPAY;
    const req = new NextRequest('http://localhost/api/webhooks/payments/razorpay/c1', {
      method: 'POST',
      body: '{"event":"paid"}',
    });
    const res = await POST(req, { params: Promise.resolve({ provider: 'razorpay', connectionId: 'c1' }) });
    expect(res.status).toBe(503);
  });

  it('rejects bad signatures (401) and accepts valid raw-body HMAC (200)', async () => {
    process.env.PAYMENT_WEBHOOK_SECRET_RAZORPAY = 'rzp_wh_test';
    const raw = '{"event":"payment_link.paid"}';
    const bad = new NextRequest('http://localhost/api/webhooks/payments/razorpay/c1', {
      method: 'POST',
      headers: { 'x-razorpay-signature': 'deadbeef' },
      body: raw,
    });
    expect((await POST(bad, { params: Promise.resolve({ provider: 'razorpay', connectionId: 'c1' }) })).status).toBe(401);

    const goodSig = crypto.createHmac('sha256', 'rzp_wh_test').update(raw).digest('hex');
    const good = new NextRequest('http://localhost/api/webhooks/payments/razorpay/c1', {
      method: 'POST',
      headers: { 'x-razorpay-signature': goodSig },
      body: raw,
    });
    expect((await POST(good, { params: Promise.resolve({ provider: 'razorpay', connectionId: 'c1' }) })).status).toBe(200);
  });
});
