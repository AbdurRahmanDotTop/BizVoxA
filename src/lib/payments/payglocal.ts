/**
 * PayGlocal Payment Gateway Adapter (Official Docs: https://payglocal.in/docs/introduction)
 *
 * Implements:
 * - PayCollect hosted payment initiation (`POST /gl/v1/payments/initiate/paycollect`)
 * - RS256 JWS request signing (`x-gl-token-external`) with Node native `node:crypto`
 * - Server-side transaction status verification (`GET /gl/v1/payments/{gid}/status`)
 * - Timing-safe webhook digest verification (`x-gl-digest` HMAC-SHA256 over raw body)
 * - Complete lifecycle mapping (success, failed, pending, cancelled)
 *
 * NEVER trusts frontend callback status alone — always verify server-side via
 * webhook signature + Status API reconciliation before marking Paid / activating account.
 */

import crypto from 'node:crypto';
import type { PaymentProviderAdapter, PaymentStatus } from './adapter';

export interface PayGlocalCredentials {
  merchantId: string;
  keyId: string; // x-gl-kid / merchant key ID
  privateKeyPem: string; // Merchant RS256 private key PEM (for x-gl-token-external JWS)
  webhookSecret?: string; // Shared HMAC secret for x-gl-digest webhook verification
  payglocalPublicKeyPem?: string; // Optional PayGlocal PUBCERT for JWE encryption if required by MID
  environment: 'sandbox' | 'live';
}

function b64url(input: Buffer | string): string {
  return Buffer.from(input).toString('base64url');
}

/** Builds a PayGlocal-compliant RS256 JWS token carrying SHA-256 request digest. */
export function normalizePemKey(raw: string): string {
  const cleaned = raw.replace(/\r\n/g, '\n').replace(/\\n/g, '\n').trim();
  return cleaned;
}

export function buildPayGlocalJws(params: {
  merchantId: string;
  keyId: string;
  privateKeyPem: string;
  payloadJson: string;
  iatMs?: number;
}): string {
  const iat = params.iatMs ?? Date.now();
  const normalizedPem = normalizePemKey(params.privateKeyPem);
  const digestBase64 = crypto.createHash('sha256').update(params.payloadJson, 'utf8').digest('base64');
  const header = {
    alg: 'RS256',
    kid: params.keyId,
    iss: params.merchantId,
    'x-gl-enc': 'false',
    'is-digested': 'true',
  };
  const body = {
    digest: digestBase64,
    digestAlgorithm: 'SHA-256',
    exp: 300000,
    iat: String(iat),
  };
  const signingInput = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(body))}`;
  const sig = crypto.createSign('RSA-SHA256').update(signingInput, 'utf8').sign(normalizedPem);
  return `${signingInput}.${sig.toString('base64url')}`;
}

/** Timing-safe HMAC-SHA256 verification for PayGlocal `x-gl-digest` header. */
export function verifyPayGlocalDigest(
  rawBody: string,
  receivedDigest: string,
  webhookSecret: string
): boolean {
  if (!rawBody || !receivedDigest || !webhookSecret) return false;
  const expectedHex = crypto.createHmac('sha256', webhookSecret).update(rawBody, 'utf8').digest('hex');
  const expectedB64 = crypto.createHmac('sha256', webhookSecret).update(rawBody, 'utf8').digest('base64');
  const recv = Buffer.from(receivedDigest.trim(), 'utf8');
  const hexBuf = Buffer.from(expectedHex, 'utf8');
  const b64Buf = Buffer.from(expectedB64, 'utf8');
  const hexOk = recv.length === hexBuf.length && crypto.timingSafeEqual(recv, hexBuf);
  const b64Ok = recv.length === b64Buf.length && crypto.timingSafeEqual(recv, b64Buf);
  return hexOk || b64Ok;
}

/** Maps PayGlocal lifecycle status strings to canonical BizVoxa PaymentStatus. */
export function mapPayGlocalStatus(rawStatus: string | undefined | null): PaymentStatus {
  const s = (rawStatus ?? '').trim().toUpperCase();
  if (['SENT_FOR_CAPTURE', 'CAPTURED', 'SUCCESS', 'SUCCEEDED', 'APPROVED', 'PAID', 'COMPLETED'].includes(s)) {
    return 'paid';
  }
  if (['CANCELLED', 'CANCELED', 'ABORTED', 'USER_CANCELLED'].includes(s)) {
    return 'cancelled';
  }
  if (['FAILURE', 'FAILED', 'DECLINED', 'ERROR', 'EXPIRED'].includes(s)) {
    return s === 'EXPIRED' ? 'expired' : 'failed';
  }
  if (['REFUNDED', 'PARTIALLY_REFUNDED'].includes(s)) {
    return s === 'REFUNDED' ? 'refunded' : 'partially_refunded';
  }
  return 'pending';
}

export class PayGlocalAdapter implements PaymentProviderAdapter {
  readonly provider = 'payglocal' as const;
  readonly capabilities = {
    paymentLinks: true,
    dynamicQr: false,
    partialPayments: false,
    refunds: true,
    cancelLink: false,
  } as const;

  constructor(
    private readonly creds: PayGlocalCredentials,
    private readonly fetchImpl: typeof fetch = fetch
  ) {}

  private get baseUrl(): string {
    return this.creds.environment === 'live'
      ? 'https://api.payglocal.in'
      : 'https://api.uat.payglocal.in';
  }

  verifyWebhookSignature(rawBody: string, signature: string, webhookSecret: string): boolean {
    return verifyPayGlocalDigest(rawBody, signature, webhookSecret);
  }

  async initiatePayCollect(input: {
    merchantTxnId: string;
    amountMinor: number;
    currency: string;
    decimalDigits?: number;
    callbackUrl: string;
    customerEmail?: string;
  }): Promise<{ gid: string; status: PaymentStatus; redirectUrl: string; statusUrl: string | null }> {
    const digits = input.decimalDigits ?? 2;
    const totalAmount = (input.amountMinor / 10 ** digits).toFixed(digits);
    const payloadJson = JSON.stringify({
      merchantTxnId: input.merchantTxnId,
      paymentData: {
        totalAmount,
        txnCurrency: input.currency.toUpperCase(),
        ...(input.customerEmail ? { billingData: { emailId: input.customerEmail } } : {}),
      },
      merchantCallbackURL: input.callbackUrl,
    });

    const token = buildPayGlocalJws({
      merchantId: this.creds.merchantId,
      keyId: this.creds.keyId,
      privateKeyPem: this.creds.privateKeyPem,
      payloadJson,
    });

    const res = await this.fetchImpl(`${this.baseUrl}/gl/v1/payments/initiate/paycollect`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-gl-token-external': token,
        'x-gl-merchantid': this.creds.merchantId,
        'x-gl-kid': this.creds.keyId,
      },
      body: payloadJson,
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      let providerMsg = '';
      try {
        const j = JSON.parse(errText) as { message?: string; detailedMessage?: string; status?: string };
        providerMsg = j.detailedMessage || j.message || j.status || '';
      } catch {
        providerMsg = errText.slice(0, 180);
      }
      throw new Error(
        `PayGlocal initiatePayCollect failed with HTTP ${res.status}${providerMsg ? `: ${providerMsg}` : ''}`
      );
    }
    const body = (await res.json()) as {
      gid?: string;
      status?: string;
      message?: string;
      data?: { redirectUrl?: string; statusUrl?: string };
    };
    const redirectUrl = body.data?.redirectUrl ?? '';
    if (!redirectUrl) {
      throw new Error(
        `PayGlocal did not return a hosted checkout redirectUrl${body.message ? `: ${body.message}` : ''}`
      );
    }
    return {
      gid: body.gid ?? '',
      status: mapPayGlocalStatus(body.status),
      redirectUrl,
      statusUrl: body.data?.statusUrl ?? null,
    };
  }

  async fetchTransactionStatus(gid: string): Promise<{
    gid: string;
    status: PaymentStatus;
    rawStatus: string;
    amountMinor: number;
    currency: string;
    merchantTxnId: string | null;
  }> {
    const path = `/gl/v1/payments/${encodeURIComponent(gid)}/status`;
    const token = buildPayGlocalJws({
      merchantId: this.creds.merchantId,
      keyId: this.creds.keyId,
      privateKeyPem: this.creds.privateKeyPem,
      payloadJson: path,
    });

    const res = await this.fetchImpl(`${this.baseUrl}${path}`, {
      method: 'GET',
      headers: {
        'x-gl-token-external': token,
        'x-gl-merchantid': this.creds.merchantId,
        'x-gl-kid': this.creds.keyId,
      },
    });
    if (!res.ok) {
      throw new Error(`PayGlocal fetchTransactionStatus failed with HTTP ${res.status}`);
    }
    const body = (await res.json()) as {
      gid?: string;
      status?: string;
      data?: { totalAmount?: string | number; txnCurrency?: string; merchantTxnId?: string };
    };
    const amt = Number(body.data?.totalAmount ?? 0);
    return {
      gid: body.gid ?? gid,
      status: mapPayGlocalStatus(body.status),
      rawStatus: body.status ?? 'UNKNOWN',
      amountMinor: Number.isFinite(amt) ? Math.round(amt * 100) : 0,
      currency: (body.data?.txnCurrency ?? 'INR').toUpperCase(),
      merchantTxnId: body.data?.merchantTxnId ?? null,
    };
  }
}
