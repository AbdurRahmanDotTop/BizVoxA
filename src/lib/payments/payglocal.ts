/**
 * PayGlocal Payment Gateway Adapter
 * Official Docs:
 * - Dashboard & Key Management: https://payglocal.in/docs/getting-started/dashboard-and-key-management
 * - PayCollect Hosted Checkout: https://payglocal.in/docs/introduction
 *
 * Implements:
 * - PayCollect hosted payment initiation (`POST /gl/v1/payments/initiate/paycollect`)
 * - Merchant RS256 JWS request signing (`x-gl-token-external`) using Node native `node:crypto`
 * - Optional RFC 7516 JWE message-level payload encryption (`RSA-OAEP-256` + `A128CBC-HS256`)
 *   using PayGlocal's `RSA_PUBCERT` certificate from GCC → Configure → Key Management System
 * - Server-side transaction status verification (`GET /gl/v1/payments/{gid}/status`)
 * - Webhook verification supporting BOTH official PayGlocal modes:
 *   1. `WEBHOOK_RSA_JWS` (`x-gl-webhook-token` / `x-gl-token` RS256 JWS public key)
 *   2. `HMAC-SHA256` (`x-gl-digest` hex or base64 with `x-gl-auth` / shared secret)
 * - Helpers for auto-parsing downloaded GCC filenames (`<KID>_<MID>.pem`, `<pubKid>_glocal.cert`)
 *   and inspecting X.509 certificate / public key validity & expiry
 *
 * NEVER trusts frontend callback status alone — always verify server-side via
 * webhook signature + Status API reconciliation before marking Paid / activating account.
 */

import crypto from 'node:crypto';
import type { PaymentProviderAdapter, PaymentStatus } from './adapter';

export type PayGlocalEncryptionMode = 'jws_only' | 'jwe_and_jws';
export type PayGlocalWebhookMode = 'auto' | 'jws' | 'hmac';

export interface PayGlocalCredentials {
  merchantId: string;
  keyId: string; // Merchant RSA Private Key ID (x-gl-kid) — from GCC → Key Management → RSA keys
  privateKeyPem: string; // Merchant RS256 private key PEM (downloaded once on key creation)
  encryptionMode?: PayGlocalEncryptionMode; // 'jws_only' (x-gl-enc: false) or 'jwe_and_jws' (x-gl-enc: true)
  publicKeyId?: string; // PayGlocal Public Certificate KID (optional, prefix before _glocal.cert)
  payglocalPublicKeyPem?: string; // PayGlocal RSA_PUBCERT (for JWE payload encryption)
  webhookMode?: PayGlocalWebhookMode; // 'auto' | 'jws' | 'hmac'
  webhookPublicKeyPem?: string; // PayGlocal WEBHOOK_RSA_JWS public key (for x-gl-webhook-token)
  webhookSecret?: string; // Shared HMAC secret (for x-gl-digest)
  defaultCountry?: string; // Optional ISO-3 country code (e.g. 'IND')
  environment: 'sandbox' | 'live';
}

function b64url(input: Buffer | string): string {
  return Buffer.from(input).toString('base64url');
}

/** Normalizes escaped `\n` and Windows CRLF line endings inside pasted PEM keys/certificates. */
export function normalizePemKey(raw: string): string {
  return raw.replace(/\r\n/g, '\n').replace(/\\n/g, '\n').trim();
}

/**
 * Extracts PayGlocal metadata safely from official downloaded filenames:
 * - Merchant Private Key: `<KID>_<MID>.pem` -> `{ kind: 'merchant_private', keyId, merchantId }`
 * - PayGlocal Public Cert: `<pubKid>_glocal.cert` / `_glocal.pem` -> `{ kind: 'payglocal_cert', publicKeyId }`
 */
export function parsePayGlocalFilename(filename: string): {
  kind: 'merchant_private' | 'payglocal_cert' | 'unknown';
  merchantId?: string;
  keyId?: string;
  publicKeyId?: string;
} {
  const base = filename.trim().replace(/^.*[/\\]/, '');
  const certMatch = base.match(/^([^_]+)_glocal\.(cert|cer|crt|pem)$/i);
  if (certMatch) {
    return { kind: 'payglocal_cert', publicKeyId: certMatch[1] };
  }
  const privMatch = base.match(/^([^_]+)_(.+)\.pem$/i);
  if (privMatch && privMatch[1] && privMatch[2] && !/^glocal$/i.test(privMatch[2])) {
    return {
      kind: 'merchant_private',
      keyId: privMatch[1],
      merchantId: privMatch[2],
    };
  }
  return { kind: 'unknown' };
}

/** Inspects a PEM X.509 certificate or RSA public key without exposing key bytes. */
export function inspectPublicKeyOrCert(rawPem: string): {
  valid: boolean;
  kind: 'certificate' | 'public_key' | 'invalid';
  algorithm?: string;
  validToIso?: string | null;
  isExpired?: boolean;
  error?: string;
} {
  const pem = normalizePemKey(rawPem);
  if (!pem) return { valid: false, kind: 'invalid', error: 'Empty PEM value.' };
  if (/PRIVATE KEY/i.test(pem)) {
    return {
      valid: false,
      kind: 'invalid',
      error: 'A private key was pasted into a public certificate/key field. Only paste PayGlocal public certificates/keys here.',
    };
  }

  if (pem.includes('BEGIN CERTIFICATE')) {
    try {
      const cert = new crypto.X509Certificate(pem);
      const validToMs = Date.parse(cert.validTo);
      const validToIso = Number.isFinite(validToMs) ? new Date(validToMs).toISOString() : null;
      const isExpired = Number.isFinite(validToMs) ? validToMs < Date.now() : false;
      return {
        valid: true,
        kind: 'certificate',
        algorithm: cert.publicKey.asymmetricKeyType ?? 'unknown',
        validToIso,
        isExpired,
      };
    } catch {
      return { valid: false, kind: 'invalid', error: 'Could not parse X.509 certificate PEM. Re-download the PayGlocal certificate file.' };
    }
  }

  if (pem.includes('BEGIN PUBLIC KEY') || pem.includes('BEGIN RSA PUBLIC KEY')) {
    try {
      const pub = crypto.createPublicKey(pem);
      if (pub.asymmetricKeyType !== 'rsa') {
        return { valid: false, kind: 'invalid', error: `Expected an RSA public key (got ${pub.asymmetricKeyType ?? 'unknown'}).` };
      }
      return {
        valid: true,
        kind: 'public_key',
        algorithm: pub.asymmetricKeyType,
        validToIso: null,
        isExpired: false,
      };
    } catch {
      return { valid: false, kind: 'invalid', error: 'Could not parse RSA public key PEM. Include the full BEGIN/END PUBLIC KEY lines.' };
    }
  }

  return {
    valid: false,
    kind: 'invalid',
    error: 'Must be a valid PEM starting with "-----BEGIN CERTIFICATE-----" or "-----BEGIN PUBLIC KEY-----".',
  };
}

/**
 * Encrypts a JSON payload string using RFC 7516 compact JWE (`RSA-OAEP-256` + `A128CBC-HS256`)
 * with PayGlocal's `RSA_PUBCERT` certificate or RSA public key.
 */
export function buildPayGlocalJwe(params: {
  payloadJson: string;
  payglocalPublicKeyPem: string;
  publicKeyId?: string;
  iatMs?: number;
}): string {
  const pem = normalizePemKey(params.payglocalPublicKeyPem);
  const pubKey = pem.includes('BEGIN CERTIFICATE')
    ? new crypto.X509Certificate(pem).publicKey
    : crypto.createPublicKey(pem);

  const iat = params.iatMs ?? Date.now();
  const protectedHeaderObj: Record<string, unknown> = {
    alg: 'RSA-OAEP-256',
    enc: 'A128CBC-HS256',
    iat: String(iat),
    exp: 300000,
  };
  if (params.publicKeyId?.trim()) {
    protectedHeaderObj.kid = params.publicKeyId.trim();
  }

  const protectedHeaderB64 = b64url(JSON.stringify(protectedHeaderObj));
  const cek = crypto.randomBytes(32); // 16-byte MAC key || 16-byte AES-128-CBC key
  const macKey = cek.subarray(0, 16);
  const encKey = cek.subarray(16, 32);
  const iv = crypto.randomBytes(16);

  const encryptedKey = crypto.publicEncrypt(
    {
      key: pubKey,
      padding: crypto.constants.RSA_PKCS1_OAEP_PADDING,
      oaepHash: 'sha256',
    },
    cek
  );

  const cipher = crypto.createCipheriv('aes-128-cbc', encKey, iv);
  const ciphertext = Buffer.concat([cipher.update(params.payloadJson, 'utf8'), cipher.final()]);

  // RFC 7518 §5.2.2.1: AL = 64-bit big-endian bit length of ASCII(protectedHeaderB64)
  const aad = Buffer.from(protectedHeaderB64, 'ascii');
  const al = Buffer.alloc(8);
  al.writeBigUInt64BE(BigInt(aad.length * 8));
  const macInput = Buffer.concat([aad, iv, ciphertext, al]);
  const fullTag = crypto.createHmac('sha256', macKey).update(macInput).digest();
  const authTag = fullTag.subarray(0, 16);

  return [
    protectedHeaderB64,
    b64url(encryptedKey),
    b64url(iv),
    b64url(ciphertext),
    b64url(authTag),
  ].join('.');
}

/** Builds a PayGlocal-compliant RS256 JWS token carrying SHA-256 digest of the payload (or JWE string). */
export function buildPayGlocalJws(params: {
  merchantId: string;
  keyId: string;
  privateKeyPem: string;
  payloadJson: string;
  isEncrypted?: boolean;
  iatMs?: number;
}): string {
  const iat = params.iatMs ?? Date.now();
  const normalizedPem = normalizePemKey(params.privateKeyPem);
  const digestBase64 = crypto.createHash('sha256').update(params.payloadJson, 'utf8').digest('base64');
  const header = {
    alg: 'RS256',
    kid: params.keyId,
    iss: params.merchantId,
    'x-gl-enc': params.isEncrypted ? 'true' : 'false',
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

/** Timing-safe HMAC-SHA256 verification for PayGlocal `x-gl-digest` header (hex or base64). */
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

/**
 * Verifies an RS256 JWS webhook signature (`x-gl-webhook-token` / `x-gl-token`)
 * using PayGlocal's `WEBHOOK_RSA_JWS` public key. Checks embedded SHA-256 body `digest`
 * when present so attackers cannot replay a valid token with a modified body.
 */
export function verifyPayGlocalWebhookJws(params: {
  jwsToken: string;
  rawBody: string;
  webhookPublicKeyPem: string;
}): { valid: boolean; reason?: string } {
  const token = params.jwsToken.trim();
  const parts = token.split('.');
  if (parts.length !== 3) return { valid: false, reason: 'Malformed JWS token (expected 3 segments).' };

  const [headerB64, payloadB64, sigB64] = parts;
  let header: { alg?: string };
  let payload: { digest?: string; digestAlgorithm?: string; iat?: string | number; exp?: number };
  try {
    header = JSON.parse(Buffer.from(headerB64, 'base64url').toString('utf8')) as { alg?: string };
    payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as typeof payload;
  } catch {
    return { valid: false, reason: 'Invalid base64url JSON in JWS webhook token.' };
  }

  if (header.alg !== 'RS256') {
    return { valid: false, reason: `Unsupported JWS alg "${String(header.alg ?? '')}" (expected RS256).` };
  }

  const keyInfo = inspectPublicKeyOrCert(params.webhookPublicKeyPem);
  if (!keyInfo.valid) return { valid: false, reason: keyInfo.error ?? 'Invalid webhook public key.' };

  const pem = normalizePemKey(params.webhookPublicKeyPem);
  const pubKey = keyInfo.kind === 'certificate' ? new crypto.X509Certificate(pem).publicKey : crypto.createPublicKey(pem);

  const signingInput = `${headerB64}.${payloadB64}`;
  const sigBuf = Buffer.from(sigB64, 'base64url');
  const sigValid = crypto.createVerify('RSA-SHA256').update(signingInput, 'utf8').verify(pubKey, sigBuf);
  if (!sigValid) return { valid: false, reason: 'RS256 JWS signature verification failed.' };

  // When PayGlocal includes a body digest claim, verify it matches exact rawBody timing-safely.
  if (typeof payload.digest === 'string' && payload.digest.trim()) {
    const expectedB64 = crypto.createHash('sha256').update(params.rawBody, 'utf8').digest('base64');
    const expectedHex = crypto.createHash('sha256').update(params.rawBody, 'utf8').digest('hex');
    const recv = Buffer.from(payload.digest.trim(), 'utf8');
    const b64Buf = Buffer.from(expectedB64, 'utf8');
    const hexBuf = Buffer.from(expectedHex, 'utf8');
    const digestOk =
      (recv.length === b64Buf.length && crypto.timingSafeEqual(recv, b64Buf)) ||
      (recv.length === hexBuf.length && crypto.timingSafeEqual(recv, hexBuf));
    if (!digestOk) return { valid: false, reason: 'JWS payload digest does not match raw webhook body.' };
  }

  return { valid: true };
}

/** Unified webhook verifier supporting both `WEBHOOK_RSA_JWS` and `x-gl-digest` HMAC-SHA256. */
export function verifyPayGlocalWebhook(params: {
  rawBody: string;
  jwsToken?: string | null;
  hmacDigest?: string | null;
  webhookMode?: PayGlocalWebhookMode;
  webhookPublicKeyPem?: string;
  webhookSecret?: string;
}): { valid: boolean; method: 'jws' | 'hmac' | 'none'; reason?: string } {
  const mode = params.webhookMode ?? 'auto';
  const jwsToken = (params.jwsToken ?? '').trim();
  const hmacDigest = (params.hmacDigest ?? '').trim();
  const pubPem = (params.webhookPublicKeyPem ?? '').trim();
  const secret = (params.webhookSecret ?? '').trim();

  if (mode === 'jws' || (mode === 'auto' && jwsToken && pubPem)) {
    if (!jwsToken || !pubPem) {
      return { valid: false, method: 'jws', reason: 'Missing x-gl-webhook-token header or Webhook JWS Public Key.' };
    }
    const res = verifyPayGlocalWebhookJws({ jwsToken, rawBody: params.rawBody, webhookPublicKeyPem: pubPem });
    return { valid: res.valid, method: 'jws', reason: res.reason };
  }

  if (mode === 'hmac' || (mode === 'auto' && hmacDigest && secret)) {
    if (!hmacDigest || !secret) {
      return { valid: false, method: 'hmac', reason: 'Missing x-gl-digest header or Webhook HMAC Secret.' };
    }
    const ok = verifyPayGlocalDigest(params.rawBody, hmacDigest, secret);
    return { valid: ok, method: 'hmac', reason: ok ? undefined : 'HMAC-SHA256 digest mismatch.' };
  }

  return {
    valid: false,
    method: 'none',
    reason: 'No matching PayGlocal webhook signature header / verification key found.',
  };
}

/** Maps official PayGlocal lifecycle status strings to canonical BizVoxa PaymentStatus. */
export function mapPayGlocalStatus(rawStatus: string | undefined | null): PaymentStatus {
  const s = (rawStatus ?? '').trim().toUpperCase();
  if (['SENT_FOR_CAPTURE', 'CAPTURED', 'SUCCESS', 'SUCCEEDED', 'APPROVED', 'PAID', 'COMPLETED'].includes(s)) {
    return 'paid';
  }
  if (s === 'AUTHORIZED') {
    return 'authorized';
  }
  if (['CANCELLED', 'CANCELED', 'ABORTED', 'USER_CANCELLED', 'CUSTOMER_CANCELLED'].includes(s)) {
    return 'cancelled';
  }
  if (['FAILURE', 'FAILED', 'DECLINED', 'ISSUER_DECLINE', 'ABANDONED', 'ERROR', 'EXPIRED'].includes(s)) {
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
    merchantUniqueId?: string;
    amountMinor: number;
    currency: string;
    decimalDigits?: number;
    callbackUrl: string;
    customerEmail?: string;
    customerName?: string;
    customerPhone?: string;
    countryIso3?: string;
  }): Promise<{ gid: string; status: PaymentStatus; redirectUrl: string; statusUrl: string | null }> {
    const digits = input.decimalDigits ?? 2;
    const totalAmount = (input.amountMinor / 10 ** digits).toFixed(digits);
    const billingData: Record<string, string> = {};
    if (input.customerEmail) billingData.emailId = input.customerEmail;
    if (input.customerName?.trim()) {
      const parts = input.customerName.trim().split(/\s+/);
      billingData.firstName = parts[0]?.slice(0, 40) || 'Customer';
      if (parts.length > 1) billingData.lastName = parts.slice(1).join(' ').slice(0, 40);
    }
    const country = (input.countryIso3 || this.creds.defaultCountry || '').trim().toUpperCase();
    if (/^[A-Z]{3}$/.test(country)) billingData.addressCountry = country;

    const cleanUniqueId = (input.merchantUniqueId || input.merchantTxnId)
      .replace(/[^a-zA-Z0-9]/g, '')
      .slice(0, 32);

    const payloadJson = JSON.stringify({
      merchantTxnId: input.merchantTxnId,
      ...(cleanUniqueId.length >= 8 ? { merchantUniqueId: cleanUniqueId } : {}),
      paymentData: {
        totalAmount,
        txnCurrency: input.currency.toUpperCase(),
        ...(Object.keys(billingData).length > 0 ? { billingData } : {}),
      },
      merchantCallbackURL: input.callbackUrl,
    });

    const useJwe =
      this.creds.encryptionMode === 'jwe_and_jws' &&
      Boolean(this.creds.payglocalPublicKeyPem?.trim());

    const requestBody = useJwe
      ? buildPayGlocalJwe({
          payloadJson,
          payglocalPublicKeyPem: this.creds.payglocalPublicKeyPem!,
          publicKeyId: this.creds.publicKeyId,
        })
      : payloadJson;

    const token = buildPayGlocalJws({
      merchantId: this.creds.merchantId,
      keyId: this.creds.keyId,
      privateKeyPem: this.creds.privateKeyPem,
      payloadJson: requestBody,
      isEncrypted: useJwe,
    });

    const res = await this.fetchImpl(`${this.baseUrl}/gl/v1/payments/initiate/paycollect`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-gl-token-external': token,
        'x-gl-merchantid': this.creds.merchantId,
        'x-gl-kid': this.creds.keyId,
      },
      body: requestBody,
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
      isEncrypted: false,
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
