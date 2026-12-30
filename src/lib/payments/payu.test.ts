import crypto from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import {
  PayUAdapter,
  computePayUForwardHash,
  verifyPayUReverseHash,
} from './payu';

const CREDS = {
  merchantKey: 'gtKFFx',
  merchantSalt: 'eCwWELxi',
  environment: 'sandbox' as const,
};

describe('PayUAdapter', () => {
  it('computes deterministic SHA-512 forward hash and builds checkout form fields', () => {
    const adapter = new PayUAdapter(CREDS);
    const input = {
      txnId: 'TXN_2026_001',
      amountMinor: 149950,
      productInfo: 'Dental Consultation',
      firstName: 'Asha',
      email: 'asha@example.com',
      surl: 'https://app.example.com/payments/result/abc',
      furl: 'https://app.example.com/payments/result/abc',
    };
    const fields = adapter.buildPaymentFormFields(input);
    expect(adapter.checkoutUrl).toBe('https://test.payu.in/_payment');
    expect(fields.amount).toBe('1499.50');
    expect(fields.hash).toBe(computePayUForwardHash(input, CREDS));
    expect(fields.hash).toHaveLength(128);
  });

  it('verifies PayU reverse SHA-512 hash and rejects tampered amount/status', () => {
    const raw = [
      CREDS.merchantSalt,
      'success',
      '', '', '', '', '',
      '', '', '', '', '',
      'asha@example.com',
      'Asha',
      'Dental Consultation',
      '1499.50',
      'TXN_2026_001',
      CREDS.merchantKey,
    ].join('|');
    const validHash = crypto.createHash('sha512').update(raw, 'utf8').digest('hex');

    expect(
      verifyPayUReverseHash(
        {
          status: 'success',
          txnId: 'TXN_2026_001',
          amount: '1499.50',
          productInfo: 'Dental Consultation',
          firstName: 'Asha',
          email: 'asha@example.com',
          receivedHash: validHash,
        },
        CREDS
      )
    ).toBe(true);

    expect(
      verifyPayUReverseHash(
        {
          status: 'success',
          txnId: 'TXN_2026_001',
          amount: '1.00', // tampered!
          productInfo: 'Dental Consultation',
          firstName: 'Asha',
          email: 'asha@example.com',
          receivedHash: validHash,
        },
        CREDS
      )
    ).toBe(false);
  });

  it('queries verify_payment against sandbox host and returns integer minor units', async () => {
    const mockFetch = vi.fn(async () =>
      new Response(
        JSON.stringify({
          status: 1,
          transaction_details: {
            TXN_2026_001: { status: 'success', amt: '1499.50', txnid: 'TXN_2026_001', mihpayid: '999888' },
          },
        }),
        { status: 200 }
      )
    );
    const adapter = new PayUAdapter(CREDS, mockFetch as typeof fetch);
    const result = await adapter.verifyPaymentStatus('TXN_2026_001');
    expect(mockFetch).toHaveBeenCalledWith(
      'https://test.payu.in/merchant/postservice.php?form=2',
      expect.objectContaining({ method: 'POST' })
    );
    expect(result).toEqual({
      status: 'success',
      amountMinor: 149950,
      currency: 'INR',
      referenceId: 'TXN_2026_001',
      mihpayid: '999888',
    });
  });
});
