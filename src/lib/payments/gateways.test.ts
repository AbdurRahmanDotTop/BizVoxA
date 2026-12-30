import crypto from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { RazorpayAdapter } from './razorpay';
import { CashfreeAdapter } from './cashfree';

describe('Wave 2A: live gateway adapter contracts', () => {
  it('Razorpay creates links, dynamic single-use QR, fetches status, refunds, and verifies HMAC', async () => {
    const mockFetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url);
      expect((init?.headers as Record<string, string>)?.authorization).toMatch(/^Basic /);
      if (u.endsWith('/payment_links')) {
        return new Response(JSON.stringify({ id: 'plink_1', short_url: 'https://rzp.io/i/demo', status: 'created' }));
      }
      if (u.endsWith('/payments/qr_codes')) {
        return new Response(JSON.stringify({ id: 'qr_1', image_url: 'https://rzp.io/qr/demo.png', status: 'active' }));
      }
      if (u.endsWith('/refund')) {
        return new Response(JSON.stringify({ id: 'rfnd_1', status: 'processed' }));
      }
      return new Response(JSON.stringify({ status: 'captured', amount: 120000, currency: 'INR', notes: { reference_id: 'ref_1' } }));
    }) as unknown as typeof fetch;

    const rzp = new RazorpayAdapter({ keyId: 'rzp_test_x', keySecret: 'sec_x', webhookSecret: 'wh_x' }, mockFetch);
    const link = await rzp.createPaymentLink({
      amountMinor: 120000,
      currency: 'INR',
      referenceId: 'ref_1',
      description: 'Seat 1 booking',
      customerName: 'Aarav',
    });
    expect(link.providerLinkId).toBe('plink_1');

    const qr = await rzp.createDynamicQr({ amountMinor: 120000, referenceId: 'ref_1', description: 'Seat 1', closeByUnixSec: 1800000000 });
    expect(qr.providerQrId).toBe('qr_1');

    const status = await rzp.fetchPaymentStatus('pay_1');
    expect(status.amountMinor).toBe(120000);

    const rf = await rzp.refundPayment({ providerPaymentId: 'pay_1', amountMinor: 50000, idempotencyNote: 'r1' });
    expect(rf.providerRefundId).toBe('rfnd_1');

    const raw = '{"event":"paid"}';
    const sig = crypto.createHmac('sha256', 'wh_x').update(raw).digest('hex');
    expect(rzp.verifyWebhookSignature(raw, sig, 'wh_x')).toBe(true);
    expect(rzp.verifyWebhookSignature(raw, 'bad', 'wh_x')).toBe(false);
  });

  it('Cashfree isolates sandbox vs live hosts and handles minor-unit conversions cleanly', async () => {
    const mockFetch = vi.fn(async (url: string | URL | Request) => {
      expect(String(url)).toContain('sandbox.cashfree.com');
      return new Response(JSON.stringify({ link_id: 'cf_1', link_url: 'https://payments.cashfree.com/demo', link_status: 'ACTIVE', link_amount: 1200, link_currency: 'INR' }));
    }) as unknown as typeof fetch;

    const cf = new CashfreeAdapter({ clientId: 'cid', clientSecret: 'csec', webhookSecret: 'whsec', environment: 'sandbox' }, mockFetch);
    const link = await cf.createPaymentLink({
      linkId: 'cf_1',
      amountMinor: 120000,
      currency: 'INR',
      purpose: 'Seat 1',
      customerName: 'Priya',
      customerPhone: '9800000000',
    });
    expect(link.providerLinkId).toBe('cf_1');

    const st = await cf.fetchPaymentLinkStatus('cf_1');
    expect(st.amountMinor).toBe(120000);

    const raw = '{"type":"PAYMENT_LINK_EVENT"}';
    const ts = '1767090000';
    const sig = crypto.createHmac('sha256', 'whsec').update(`${ts}${raw}`).digest('base64');
    expect(cf.verifyWebhookSignature(raw, sig, 'whsec', ts)).toBe(true);
  });
});
