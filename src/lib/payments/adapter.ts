/**
 * Gateway-Agnostic Payment Adapter Contract, Webhook HMAC Verification,
 * Server Reconciliation Guard, Offline Verification Rules & GST Tax Math
 * (PRD-02 §§6.13–6.14, 10.2, 11.4, 13.6–13.7; PRD-P8).
 */

import crypto from 'node:crypto';

export type PaymentProvider =
  | 'razorpay'
  | 'cashfree'
  | 'payu'
  | 'stripe'
  | 'paypal'
  | 'payglocal'
  | 'upi_qr'
  | 'bank_transfer'
  | 'cash';

export type PaymentStatus =
  | 'created'
  | 'pending'
  | 'authorized'
  | 'paid'
  | 'partially_paid'
  | 'failed'
  | 'expired'
  | 'cancelled'
  | 'refund_pending'
  | 'partially_refunded'
  | 'refunded'
  | 'disputed'
  | 'offline_awaiting_verification'
  | 'offline_verified';

export interface ProviderCapabilities {
  paymentLinks: boolean;
  dynamicQr: boolean;
  partialPayments: boolean;
  refunds: boolean;
  cancelLink: boolean;
}

export interface PaymentProviderAdapter {
  readonly provider: PaymentProvider;
  readonly capabilities: ProviderCapabilities;
  verifyWebhookSignature(rawBody: string, signature: string, webhookSecret: string, timestamp?: string): boolean;
}

/**
 * Shared structured HTTP error thrown by all online payment adapters so
 * real provider error messages (`Currency USD is not enabled`, cross-border
 * restrictions, invalid params, auth errors) are never swallowed into generic 502s.
 * NEVER include secret keys or auth headers in `message`.
 */
export class ProviderHttpError extends Error {
  constructor(
    public readonly provider: PaymentProvider,
    public readonly httpStatus: number,
    message: string,
    public readonly providerCode?: string,
    public readonly providerType?: string,
    public readonly providerMessage?: string
  ) {
    super(message);
    this.name = 'ProviderHttpError';
  }
}

export async function parseProviderHttpError(
  res: Response,
  provider: PaymentProvider,
  label: string,
  action: string
): Promise<ProviderHttpError> {
  const raw = await res.text().catch(() => '');
  let msg = '';
  let code: string | undefined;
  let type: string | undefined;
  try {
    const j = JSON.parse(raw) as {
      message?: string;
      detailedMessage?: string;
      code?: string;
      type?: string;
      status?: string;
      error?: string | { message?: string; description?: string; code?: string; type?: string };
      error_description?: string;
    };
    if (j.error && typeof j.error === 'object') {
      msg = j.error.message || j.error.description || '';
      code = j.error.code;
      type = j.error.type;
    } else {
      msg = j.detailedMessage || j.message || j.error_description || (typeof j.error === 'string' ? j.error : '') || j.status || '';
      code = j.code;
      type = j.type;
    }
  } catch {
    msg = raw.slice(0, 200);
  }
  const cleanMsg = msg.replace(/\s+/g, ' ').trim().slice(0, 280);
  const full = cleanMsg
    ? `${label} ${action} failed (HTTP ${res.status}): ${cleanMsg}`
    : `${label} ${action} failed with HTTP ${res.status}`;
  return new ProviderHttpError(provider, res.status, full, code, type, cleanMsg || undefined);
}

/** Timing-safe HMAC-SHA256 hex verifier (Razorpay X-Razorpay-Signature). */
export function verifyHmacHexSignature(
  rawBody: string,
  receivedHex: string,
  secret: string
): boolean {
  if (!secret || !receivedHex) return false;
  const expected = crypto.createHmac('sha256', secret).update(rawBody, 'utf8').digest('hex');
  const a = Buffer.from(receivedHex.trim().toLowerCase(), 'utf8');
  const b = Buffer.from(expected, 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/** Timing-safe Cashfree base64 HMAC-SHA256 verifier (timestamp + rawBody). */
export function verifyCashfreeSignature(
  rawBody: string,
  timestamp: string,
  receivedBase64: string,
  secret: string
): boolean {
  if (!secret || !timestamp || !receivedBase64) return false;
  const expected = crypto
    .createHmac('sha256', secret)
    .update(`${timestamp}${rawBody}`, 'utf8')
    .digest('base64');
  const a = Buffer.from(receivedBase64.trim(), 'utf8');
  const b = Buffer.from(expected, 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export type ReconciliationOutcome =
  | { outcome: 'matched'; newStatus: 'paid'; latePaymentReview: boolean }
  | { outcome: 'amount_mismatch' | 'currency_mismatch' | 'reference_mismatch' | 'not_paid'; newStatus: 'disputed' | 'pending' };

/**
 * Authoritative reconciliation gate before marking ANY online payment PAID.
 * Requires verified provider status query matching exact amount, currency & ref.
 */
export function reconcileVerifiedPayment(params: {
  intentAmountMinor: number;
  intentCurrency: string;
  intentReferenceId: string;
  bookingHoldExpired: boolean;
  providerStatus: string;
  providerAmountMinor: number;
  providerCurrency: string;
  providerReferenceId: string;
}): ReconciliationOutcome {
  if (params.providerReferenceId !== params.intentReferenceId) {
    return { outcome: 'reference_mismatch', newStatus: 'disputed' };
  }
  if (params.providerCurrency.toUpperCase() !== params.intentCurrency.toUpperCase()) {
    return { outcome: 'currency_mismatch', newStatus: 'disputed' };
  }
  if (params.providerAmountMinor !== params.intentAmountMinor) {
    return { outcome: 'amount_mismatch', newStatus: 'disputed' };
  }
  const settled = ['paid', 'captured', 'success'].includes(params.providerStatus.toLowerCase());
  if (!settled) {
    return { outcome: 'not_paid', newStatus: 'pending' };
  }
  return {
    outcome: 'matched',
    newStatus: 'paid',
    latePaymentReview: params.bookingHoldExpired,
  };
}

/**
 * Offline payment human-only verification guard:
 * customer screenshots or text messages NEVER auto-approve payment!
 */
export function canVerifyOfflinePayment(params: {
  actorIsAuthorizedStaff: boolean;
  isAutomatedOcrOrCustomer: boolean;
  amountMinor: number;
  dualApprovalThresholdMinor: number | null;
  hasSecondApprover: boolean;
}): { allowed: boolean; reason?: string } {
  if (params.isAutomatedOcrOrCustomer) {
    return { allowed: false, reason: 'Offline payments require authorized human verification.' };
  }
  if (!params.actorIsAuthorizedStaff) {
    return { allowed: false, reason: 'Missing finance/admin offline verification permission.' };
  }
  if (
    params.dualApprovalThresholdMinor !== null &&
    params.amountMinor >= params.dualApprovalThresholdMinor &&
    !params.hasSecondApprover
  ) {
    return { allowed: false, reason: 'Second staff approver required above threshold.' };
  }
  return { allowed: true };
}

/**
 * Configurable GST tax split in integer minor units (no hardcoded legal GST rate!).
 */
export function computeGstSplitMinor(params: {
  subtotalMinor: number;
  taxRateBps: number; // e.g. 1800 = 18.00%
  sellerStateCode: string;
  placeOfSupplyStateCode: string;
}): { cgstMinor: number; sgstMinor: number; igstMinor: number; totalMinor: number } {
  const taxMinor = Math.round((params.subtotalMinor * params.taxRateBps) / 10_000);
  const intraState =
    params.sellerStateCode.trim().toUpperCase() ===
    params.placeOfSupplyStateCode.trim().toUpperCase();
  if (intraState) {
    const cgstMinor = Math.floor(taxMinor / 2);
    const sgstMinor = taxMinor - cgstMinor;
    return { cgstMinor, sgstMinor, igstMinor: 0, totalMinor: params.subtotalMinor + taxMinor };
  }
  return { cgstMinor: 0, sgstMinor: 0, igstMinor: taxMinor, totalMinor: params.subtotalMinor + taxMinor };
}
