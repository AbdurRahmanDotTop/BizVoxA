import { describe, expect, it } from 'vitest';
import {
  buildValidatedUpiQrPayload,
  computePayableBreakdown,
  formatGatewayOptionLabel,
} from './payable-summary';

describe('payable breakdown & dynamic UPI QR payload', () => {
  it('computes exact minor/major payable total with discount, tax, and fee', () => {
    const res = computePayableBreakdown({
      baseMinor: 100000, // INR 1000.00
      discountMinor: 10000, // -100.00
      taxRateBps: 1800, // 18% GST on 900.00 = 162.00
      feeMinor: 0,
      currency: 'INR',
    });
    expect(res.totalMinor).toBe(106200);
    expect(res.amountMajorFixed).toBe('1062.00');
  });

  it('builds a validated UPI deep link encoding exact decimal payable amount', () => {
    const qr = buildValidatedUpiQrPayload({
      vpa: 'bizvoxa@ybl',
      payeeName: 'BizVoxa',
      totalMinor: 959040,
      currency: 'INR',
      note: 'Starter Annual',
    });
    expect(qr.ok).toBe(true);
    expect(qr.amountMajorFixed).toBe('9590.40');
    expect(qr.deepLink).toContain('pa=bizvoxa%40ybl');
    expect(qr.deepLink).toContain('am=9590.40');
    expect(qr.deepLink).toContain('cu=INR');
  });

  it('rejects non-INR UPI QR, invalid VPA, and zero payable amount', () => {
    expect(buildValidatedUpiQrPayload({ vpa: 'bad-vpa', payeeName: 'B', totalMinor: 100, currency: 'INR' }).ok).toBe(false);
    expect(buildValidatedUpiQrPayload({ vpa: 'ok@ybl', payeeName: 'B', totalMinor: 1000, currency: 'USD' }).ok).toBe(false);
    expect(buildValidatedUpiQrPayload({ vpa: 'ok@ybl', payeeName: 'B', totalMinor: 0, currency: 'INR' }).ok).toBe(false);
  });

  it('deduplicates gateway dropdown option labels cleanly', () => {
    expect(formatGatewayOptionLabel('UPI / QR Code / VPA (Manual Verification)', 'UPI / QR Code / VPA (Manual Verification)')).toBe(
      'UPI / QR Code / VPA (Manual Verification)'
    );
    expect(formatGatewayOptionLabel('Direct Bank Transfer', 'Direct Bank Transfer (NEFT / RTGS / IMPS / UPI)')).toBe(
      'Direct Bank Transfer (NEFT / RTGS / IMPS / UPI)'
    );
    expect(formatGatewayOptionLabel('Primary Bank', 'Direct Bank Transfer (NEFT / RTGS / IMPS / UPI)')).toBe(
      'Primary Bank (Direct Bank Transfer (NEFT / RTGS / IMPS / UPI))'
    );
  });
});
