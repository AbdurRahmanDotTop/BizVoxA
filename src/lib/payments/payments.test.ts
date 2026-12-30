import crypto from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  canVerifyOfflinePayment,
  computeGstSplitMinor,
  reconcileVerifiedPayment,
  verifyCashfreeSignature,
  verifyHmacHexSignature,
} from './adapter';

describe('Phase 8: payments webhook HMAC, reconciliation, offline & GST math', () => {
  it('verifies Razorpay hex HMAC and Cashfree timestamped base64 HMAC timing-safely', () => {
    const body = '{"event":"payment_link.paid"}';
    const rzpSig = crypto.createHmac('sha256', 'rzp_sec').update(body).digest('hex');
    expect(verifyHmacHexSignature(body, rzpSig, 'rzp_sec')).toBe(true);
    expect(verifyHmacHexSignature(body, rzpSig, 'wrong_sec')).toBe(false);
    expect(verifyHmacHexSignature(body, '', 'rzp_sec')).toBe(false);

    const ts = '1767090000';
    const cfSig = crypto.createHmac('sha256', 'cf_sec').update(`${ts}${body}`).digest('base64');
    expect(verifyCashfreeSignature(body, ts, cfSig, 'cf_sec')).toBe(true);
    expect(verifyCashfreeSignature(body, ts, 'bad', 'cf_sec')).toBe(false);
  });

  it('catches amount/currency/reference mismatches and flags late payments on expired holds', () => {
    expect(
      reconcileVerifiedPayment({
        intentAmountMinor: 120000,
        intentCurrency: 'INR',
        intentReferenceId: 'ref-1',
        bookingHoldExpired: false,
        providerStatus: 'captured',
        providerAmountMinor: 119900,
        providerCurrency: 'INR',
        providerReferenceId: 'ref-1',
      })
    ).toEqual({ outcome: 'amount_mismatch', newStatus: 'disputed' });

    expect(
      reconcileVerifiedPayment({
        intentAmountMinor: 120000,
        intentCurrency: 'INR',
        intentReferenceId: 'ref-1',
        bookingHoldExpired: true,
        providerStatus: 'paid',
        providerAmountMinor: 120000,
        providerCurrency: 'INR',
        providerReferenceId: 'ref-1',
      })
    ).toEqual({ outcome: 'matched', newStatus: 'paid', latePaymentReview: true });
  });

  it('blocks automated/customer offline approvals and enforces optional dual approval', () => {
    expect(
      canVerifyOfflinePayment({
        actorIsAuthorizedStaff: true,
        isAutomatedOcrOrCustomer: true,
        amountMinor: 50000,
        dualApprovalThresholdMinor: null,
        hasSecondApprover: false,
      }).allowed
    ).toBe(false);

    expect(
      canVerifyOfflinePayment({
        actorIsAuthorizedStaff: true,
        isAutomatedOcrOrCustomer: false,
        amountMinor: 500000,
        dualApprovalThresholdMinor: 200000,
        hasSecondApprover: false,
      }).allowed
    ).toBe(false);

    expect(
      canVerifyOfflinePayment({
        actorIsAuthorizedStaff: true,
        isAutomatedOcrOrCustomer: false,
        amountMinor: 500000,
        dualApprovalThresholdMinor: 200000,
        hasSecondApprover: true,
      }).allowed
    ).toBe(true);
  });

  it('computes intra-state CGST+SGST vs inter-state IGST in integer paise', () => {
    expect(
      computeGstSplitMinor({
        subtotalMinor: 100000,
        taxRateBps: 1800,
        sellerStateCode: 'MH',
        placeOfSupplyStateCode: 'MH',
      })
    ).toEqual({ cgstMinor: 9000, sgstMinor: 9000, igstMinor: 0, totalMinor: 118000 });

    expect(
      computeGstSplitMinor({
        subtotalMinor: 100000,
        taxRateBps: 1800,
        sellerStateCode: 'MH',
        placeOfSupplyStateCode: 'KA',
      })
    ).toEqual({ cgstMinor: 0, sgstMinor: 0, igstMinor: 18000, totalMinor: 118000 });
  });
});
