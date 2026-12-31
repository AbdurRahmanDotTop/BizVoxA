/**
 * PayU Tenant-Owned Payment Adapter (PRD-02 §6.13, PRD-P8 §P8.2).
 * Implements PayU India SHA-512 forward/reverse hash signing, sandbox/live host
 * isolation, timing-safe webhook verification, and server-side verify_payment.
 *
 * Security:
 * - Zero card PAN/CVV/UPI PIN storage.
 * - Never trusts browser callback redirects alone; always verify reverse hash
 *   AND run server-side `verify_payment` status check before marking PAID.
 */

import crypto from 'node:crypto';
import {
  parseProviderHttpError,
  verifyHmacHexSignature,
  type PaymentProviderAdapter,
} from './adapter';

export interface PayUCredentials {
  merchantKey: string;
  merchantSalt: string;
  environment: 'sandbox' | 'live';
}

export interface PayUFormInput {
  txnId: string;
  amountMinor: number;
  productInfo: string;
  firstName: string;
  email: string;
  phone?: string;
  surl: string;
  furl: string;
  udf1?: string;
  udf2?: string;
  udf3?: string;
  udf4?: string;
  udf5?: string;
}

function sha512Hex(input: string): string {
  return crypto.createHash('sha512').update(input, 'utf8').digest('hex');
}

function timingSafeHexEqual(receivedHex: string, expectedHex: string): boolean {
  if (!receivedHex || !expectedHex) return false;
  const a = Buffer.from(receivedHex.trim().toLowerCase(), 'utf8');
  const b = Buffer.from(expectedHex.trim().toLowerCase(), 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export function formatMinorToPayUAmount(amountMinor: number): string {
  if (!Number.isInteger(amountMinor) || amountMinor <= 0) {
    throw new Error('PayU amountMinor must be a positive integer');
  }
  return (amountMinor / 100).toFixed(2);
}

/**
 * Forward hash: sha512(key|txnid|amount|productinfo|firstname|email|udf1|udf2|udf3|udf4|udf5||||||salt)
 */
export function computePayUForwardHash(input: PayUFormInput, creds: Pick<PayUCredentials, 'merchantKey' | 'merchantSalt'>): string {
  const amount = formatMinorToPayUAmount(input.amountMinor);
  const raw = [
    creds.merchantKey,
    input.txnId,
    amount,
    input.productInfo,
    input.firstName,
    input.email,
    input.udf1 ?? '',
    input.udf2 ?? '',
    input.udf3 ?? '',
    input.udf4 ?? '',
    input.udf5 ?? '',
    '', '', '', '', '',
    creds.merchantSalt,
  ].join('|');
  return sha512Hex(raw);
}

/**
 * Reverse hash for PayU response/webhook verification:
 * sha512(salt|status||||||udf5|udf4|udf3|udf2|udf1|email|firstname|productinfo|amount|txnid|key)
 */
export function verifyPayUReverseHash(
  fields: {
    status: string;
    txnId: string;
    amount: string;
    productInfo: string;
    firstName: string;
    email: string;
    receivedHash: string;
    additionalCharges?: string;
    udf1?: string;
    udf2?: string;
    udf3?: string;
    udf4?: string;
    udf5?: string;
  },
  creds: Pick<PayUCredentials, 'merchantKey' | 'merchantSalt'>
): boolean {
  const base = [
    creds.merchantSalt,
    fields.status,
    '', '', '', '', '',
    fields.udf5 ?? '',
    fields.udf4 ?? '',
    fields.udf3 ?? '',
    fields.udf2 ?? '',
    fields.udf1 ?? '',
    fields.email,
    fields.firstName,
    fields.productInfo,
    fields.amount,
    fields.txnId,
    creds.merchantKey,
  ].join('|');
  const raw = fields.additionalCharges ? `${fields.additionalCharges}|${base}` : base;
  return timingSafeHexEqual(fields.receivedHash, sha512Hex(raw));
}

export class PayUAdapter implements PaymentProviderAdapter {
  readonly provider = 'payu' as const;
  readonly capabilities = {
    paymentLinks: true,
    dynamicQr: false,
    partialPayments: false,
    refunds: true,
    cancelLink: false,
  } as const;

  constructor(
    private readonly creds: PayUCredentials,
    private readonly fetchImpl: typeof fetch = fetch
  ) {}

  get checkoutUrl(): string {
    return this.creds.environment === 'live'
      ? 'https://secure.payu.in/_payment'
      : 'https://test.payu.in/_payment';
  }

  private get verifyUrl(): string {
    return this.creds.environment === 'live'
      ? 'https://info.payu.in/merchant/postservice.php?form=2'
      : 'https://test.payu.in/merchant/postservice.php?form=2';
  }

  verifyWebhookSignature(rawBody: string, signature: string, webhookSecret: string): boolean {
    return verifyHmacHexSignature(rawBody, signature, webhookSecret);
  }

  buildPaymentFormFields(input: PayUFormInput): Record<string, string> {
    return {
      key: this.creds.merchantKey,
      txnid: input.txnId,
      amount: formatMinorToPayUAmount(input.amountMinor),
      productinfo: input.productInfo,
      firstname: input.firstName,
      email: input.email,
      ...(input.phone ? { phone: input.phone } : {}),
      surl: input.surl,
      furl: input.furl,
      udf1: input.udf1 ?? '',
      udf2: input.udf2 ?? '',
      udf3: input.udf3 ?? '',
      udf4: input.udf4 ?? '',
      udf5: input.udf5 ?? '',
      hash: computePayUForwardHash(input, this.creds),
    };
  }

  async verifyPaymentStatus(txnId: string): Promise<{
    status: string;
    amountMinor: number;
    currency: string;
    referenceId: string;
    mihpayid: string | null;
  }> {
    const command = 'verify_payment';
    const hash = sha512Hex(`${this.creds.merchantKey}|${command}|${txnId}|${this.creds.merchantSalt}`);
    const body = new URLSearchParams({
      key: this.creds.merchantKey,
      command,
      var1: txnId,
      hash,
    });

    const res = await this.fetchImpl(this.verifyUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    });
    if (!res.ok) throw await parseProviderHttpError(res, 'payu', 'PayU', 'verify_payment');
    const data = (await res.json()) as {
      status: number;
      transaction_details?: Record<string, { status?: string; amt?: string; txnid?: string; mihpayid?: string }>;
    };
    const detail = data.transaction_details?.[txnId];
    if (!detail) {
      return { status: 'not_found', amountMinor: 0, currency: 'INR', referenceId: txnId, mihpayid: null };
    }
    const amtNum = Number(detail.amt ?? 0);
    return {
      status: detail.status ?? 'unknown',
      amountMinor: Number.isFinite(amtNum) ? Math.round(amtNum * 100) : 0,
      currency: 'INR',
      referenceId: detail.txnid ?? txnId,
      mihpayid: detail.mihpayid ?? null,
    };
  }
}
