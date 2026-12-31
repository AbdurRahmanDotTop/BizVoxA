/**
 * Unified Payment Gateway Checkout, Verification & Diagnostic Engine.
 * Reused identically by BOTH:
 * - System A: Platform billing (`/api/onboarding/activation`, `/api/v1/billing/upgrade`, `/api/admin/platform-gateways/test`)
 * - System B: Tenant billing (`/api/v1/payments/links`, `/api/v1/payments/connections/test`)
 *
 * Security invariants:
 * - NEVER exposes secret keys, PEM keys, webhook secrets, or stack traces to end users.
 * - NEVER simulates checkout URLs or auto-marks payments paid without server-side verification.
 * - Distinguishes configuration errors, authentication failures, environment mismatches,
 *   unsupported currencies, timeouts, and gateway-side failures cleanly.
 */

import crypto from 'node:crypto';
import { ProviderHttpError, type PaymentProvider, type PaymentStatus } from './adapter';
import { decrypt } from '@/lib/whatsapp/encryption';
import {
  PayGlocalAdapter,
  inspectPublicKeyOrCert,
  normalizePemKey,
  type PayGlocalEncryptionMode,
  type PayGlocalWebhookMode,
} from './payglocal';
import { RazorpayAdapter } from './razorpay';
import { CashfreeAdapter } from './cashfree';
import { PayUAdapter } from './payu';
import {
  StripeAdapter,
  StripeApiError,
  validateStripeKeyPrefix,
  validateStripePublishableKeyPrefix,
} from './stripe';
import { PayPalAdapter } from './paypal';
import { GATEWAY_REGISTRY } from './registry';

export type GatewayHealthStatus =
  | 'configured'
  | 'configuration_invalid'
  | 'connected'
  | 'disconnected'
  | 'operational'
  | 'error';

export type GatewayDiagnosticCode =
  | 'CONFIGURATION_INVALID'
  | 'AUTH_FAILED'
  | 'ENVIRONMENT_MISMATCH'
  | 'CURRENCY_UNSUPPORTED'
  | 'INVALID_AMOUNT'
  | 'WEBHOOK_MISSING'
  | 'SESSION_FAILED'
  | 'TIMEOUT'
  | 'NETWORK_ERROR'
  | 'DECLINED'
  | 'UNSUPPORTED_PROVIDER';

export class GatewayDiagnosticError extends Error {
  constructor(
    public readonly code: GatewayDiagnosticCode,
    public readonly userMessage: string,
    public readonly adminDiagnostic: string,
    public readonly httpStatus = 422,
    public readonly retryable = false
  ) {
    super(userMessage);
    this.name = 'GatewayDiagnosticError';
  }
}

export interface DecryptedConnectionRow {
  id: string;
  provider: PaymentProvider;
  environment: 'sandbox' | 'live';
  display_label: string;
  key_id_enc: string;
  key_secret_enc: string;
  webhook_secret_enc: string;
  public_config: Record<string, unknown>;
  is_active: boolean;
}

export interface CheckoutSessionResult {
  checkoutMode: 'redirect' | 'razorpay_modal' | 'payu_form';
  providerReferenceId: string;
  checkoutUrl: string | null;
  gatewayPayloadMeta: Record<string, unknown>;
  expiresAtIso: string;
}

export interface GatewayHealthResult {
  healthStatus: GatewayHealthStatus;
  ok: boolean;
  code: string;
  summary: string;
  details: string[];
  environment: 'sandbox' | 'live';
  webhookConfigured: boolean;
  latencyMs: number;
  checkedAt: string;
}

function safeDecrypt(val: string | null | undefined): { ok: boolean; value: string; error?: string } {
  if (!val) return { ok: true, value: '' };
  try {
    return { ok: true, value: decrypt(val) };
  } catch (err) {
    return {
      ok: false,
      value: '',
      error: err instanceof Error ? err.message : 'Unable to decrypt stored secret',
    };
  }
}

/** Supports both legacy `MID::KID` and full PayGlocal GCC Key Management metadata in `publicConfig`. */
export function parsePayGlocalCreds(params: {
  rawKeyId: string;
  rawSecret: string;
  webhookSecret: string;
  publicConfig: Record<string, unknown>;
  environment: 'sandbox' | 'live';
}): {
  merchantId: string;
  keyId: string;
  privateKeyPem: string;
  encryptionMode: PayGlocalEncryptionMode;
  publicKeyId: string;
  payglocalPublicKeyPem: string;
  webhookMode: PayGlocalWebhookMode;
  webhookPublicKeyPem: string;
  webhookSecret: string;
  webhookKeyExpiresAt: string;
  defaultCountry: string;
  issues: string[];
  warnings: string[];
} {
  const issues: string[] = [];
  const warnings: string[] = [];
  const cfg = params.publicConfig ?? {};

  const cfgMid = typeof cfg.merchantId === 'string' ? cfg.merchantId.trim() : '';
  const cfgKid = typeof cfg.keyId === 'string' ? cfg.keyId.trim() : '';
  let merchantId = cfgMid;
  let keyId = cfgKid;

  if (!merchantId || !keyId) {
    if (params.rawKeyId.includes('::')) {
      const [m, k] = params.rawKeyId.split('::');
      merchantId = merchantId || (m ?? '').trim();
      keyId = keyId || (k ?? '').trim();
    } else if (!merchantId && params.rawKeyId.trim()) {
      merchantId = params.rawKeyId.trim();
    }
  }

  const encryptionMode: PayGlocalEncryptionMode =
    cfg.encryptionMode === 'jwe_and_jws' ? 'jwe_and_jws' : 'jws_only';
  const publicKeyId = typeof cfg.publicKeyId === 'string' ? cfg.publicKeyId.trim() : '';
  const payglocalPublicKeyPem =
    typeof cfg.payglocalPublicKeyPem === 'string' ? normalizePemKey(cfg.payglocalPublicKeyPem) : '';

  const webhookMode: PayGlocalWebhookMode =
    cfg.webhookMode === 'jws' || cfg.webhookMode === 'hmac' ? cfg.webhookMode : 'auto';
  const webhookPublicKeyPem =
    typeof cfg.webhookPublicKeyPem === 'string' ? normalizePemKey(cfg.webhookPublicKeyPem) : '';
  const webhookSecret = params.webhookSecret.trim();
  const webhookKeyExpiresAt =
    typeof cfg.webhookKeyExpiresAt === 'string' ? cfg.webhookKeyExpiresAt.trim() : '';
  const defaultCountry =
    typeof cfg.defaultCountry === 'string' && /^[A-Za-z]{3}$/.test(cfg.defaultCountry.trim())
      ? cfg.defaultCountry.trim().toUpperCase()
      : 'IND';

  const privateKeyPem = normalizePemKey(params.rawSecret);

  // 1. Merchant ID & Private Key ID (KID)
  if (!merchantId) {
    issues.push('Missing PayGlocal Merchant ID (MID). Find it in GCC → Profile → My Account → TID Details.');
  }
  if (!keyId) {
    issues.push('Missing Private Key ID (KID). Find it in GCC → Configure → Key Management System → RSA keys (e.g. kId-cTwVPjp5l2c3xHo3).');
  } else if (merchantId && merchantId.toLowerCase() === keyId.toLowerCase()) {
    issues.push(
      'Private Key ID (KID) cannot be identical to Merchant ID (MID). Copy the active Key ID from PayGlocal Dashboard → Configure → Key Management System → RSA keys (starts with kId-... or UUID before the underscore in your .pem filename).'
    );
  }

  // 2. Merchant RS256 Private Key (PEM)
  if (!privateKeyPem) {
    issues.push('Missing Merchant RS256 Private Key (PEM). Download it once when generating an RSA key in PayGlocal KMS.');
  } else if (/PUBLIC KEY|BEGIN CERTIFICATE/i.test(privateKeyPem) && !/PRIVATE KEY/i.test(privateKeyPem)) {
    issues.push(
      'A public key or certificate was pasted into the Merchant Private Key field. Paste your downloaded RSA PRIVATE KEY (.pem) here — put PayGlocal\'s certificate in the "PayGlocal Public Certificate" field instead.'
    );
  } else if (!privateKeyPem.includes('BEGIN') || !privateKeyPem.includes('PRIVATE KEY')) {
    issues.push(
      'Merchant Private Key must be a valid RSA PEM private key starting with "-----BEGIN PRIVATE KEY-----" (do not paste a short API secret).'
    );
  } else {
    try {
      const keyObj = crypto.createPrivateKey(privateKeyPem);
      if (keyObj.asymmetricKeyType !== 'rsa') {
        issues.push(`PayGlocal private key must be RSA (got ${keyObj.asymmetricKeyType ?? 'unknown'}).`);
      } else {
        const modLen = keyObj.asymmetricKeyDetails?.modulusLength ?? 0;
        if (modLen > 0 && modLen < 2048) {
          warnings.push(`Merchant RSA private key modulus is ${modLen}-bit; PayGlocal recommends 2048-bit or higher.`);
        }
      }
    } catch {
      issues.push('Merchant RS256 Private Key PEM could not be parsed. Re-upload the .pem file downloaded from PayGlocal KMS including BEGIN/END lines.');
    }
  }

  // 3. PayGlocal Public Certificate (for JWE message-level encryption)
  if (encryptionMode === 'jwe_and_jws') {
    if (!payglocalPublicKeyPem) {
      issues.push('JWE + JWS mode requires PayGlocal Public Certificate (RSA_PUBCERT) from GCC → Key Management System → PayGlocal certificate.');
    } else {
      const certInfo = inspectPublicKeyOrCert(payglocalPublicKeyPem);
      if (!certInfo.valid) {
        issues.push(`PayGlocal Public Certificate invalid: ${certInfo.error ?? 'Check PEM format.'}`);
      } else if (certInfo.isExpired) {
        issues.push(`PayGlocal Public Certificate expired on ${certInfo.validToIso?.slice(0, 10) ?? 'unknown'}. Re-download the active certificate from PayGlocal KMS.`);
      }
    }
  } else if (payglocalPublicKeyPem) {
    const certInfo = inspectPublicKeyOrCert(payglocalPublicKeyPem);
    if (!certInfo.valid) {
      warnings.push(`Optional PayGlocal Public Certificate looks invalid: ${certInfo.error ?? 'Check PEM.'}`);
    } else if (certInfo.isExpired) {
      warnings.push(`Stored PayGlocal Public Certificate expired on ${certInfo.validToIso?.slice(0, 10) ?? 'unknown'}.`);
    }
  }

  // 4. Webhook Verification (WEBHOOK_RSA_JWS and/or x-gl-digest HMAC)
  if (webhookPublicKeyPem) {
    const whInfo = inspectPublicKeyOrCert(webhookPublicKeyPem);
    if (!whInfo.valid) {
      issues.push(`Webhook JWS Public Key invalid: ${whInfo.error ?? 'Check PEM format.'}`);
    } else if (whInfo.isExpired) {
      warnings.push(`Webhook JWS Public Key certificate expired on ${whInfo.validToIso?.slice(0, 10) ?? 'unknown'}. Request a fresh key from PayGlocal.`);
    }
  }
  if (webhookKeyExpiresAt) {
    const expMs = Date.parse(webhookKeyExpiresAt);
    if (Number.isFinite(expMs)) {
      const daysLeft = Math.floor((expMs - Date.now()) / 86_400_000);
      if (daysLeft < 0) {
        warnings.push(`PayGlocal Webhook JWS Key expired on ${webhookKeyExpiresAt.slice(0, 10)}. Check GCC → Webhook JWS keys and rotate before relying on webhooks.`);
      } else if (daysLeft <= 30) {
        warnings.push(`PayGlocal Webhook JWS Key expires in ${daysLeft} day(s) (${webhookKeyExpiresAt.slice(0, 10)}).`);
      }
    }
  }

  if (webhookMode === 'jws' && !webhookPublicKeyPem) {
    issues.push('Webhook mode is set to JWS, but Webhook JWS Public Key (WEBHOOK_RSA_JWS) is empty.');
  } else if (webhookMode === 'hmac' && !webhookSecret) {
    issues.push('Webhook mode is set to HMAC, but Webhook HMAC Secret (x-gl-digest) is empty.');
  } else if (webhookMode === 'auto' && !webhookPublicKeyPem && !webhookSecret) {
    warnings.push('Neither Webhook JWS Public Key nor HMAC Secret is set — automatic webhook settlement stays blocked until at least one is configured.');
  }

  if (typeof cfg.defaultCountry === 'string' && cfg.defaultCountry.trim() && !/^[A-Za-z]{3}$/.test(cfg.defaultCountry.trim())) {
    warnings.push('Default Billing Country should be a 3-letter ISO code (e.g. IND, USA, GBR).');
  }

  return {
    merchantId,
    keyId,
    privateKeyPem,
    encryptionMode,
    publicKeyId,
    payglocalPublicKeyPem,
    webhookMode,
    webhookPublicKeyPem,
    webhookSecret,
    webhookKeyExpiresAt,
    defaultCountry,
    issues,
    warnings,
  };
}

export function validateGatewayConfiguration(params: {
  provider: PaymentProvider;
  environment: 'sandbox' | 'live';
  keyId: string;
  keySecret: string;
  webhookSecret: string;
  publicConfig: Record<string, unknown>;
}): { valid: boolean; issues: string[]; warnings: string[] } {
  const issues: string[] = [];
  const warnings: string[] = [];
  const spec = GATEWAY_REGISTRY[params.provider];
  const { keyId, keySecret, webhookSecret, publicConfig, environment } = params;

  if (params.provider === 'payglocal') {
    const pg = parsePayGlocalCreds({ rawKeyId: keyId, rawSecret: keySecret, webhookSecret, publicConfig, environment });
    issues.push(...pg.issues);
    warnings.push(...pg.warnings);
  } else if (params.provider === 'razorpay') {
    if (!keyId) issues.push('Missing Razorpay Key ID.');
    else if (environment === 'sandbox' && !keyId.startsWith('rzp_test_')) {
      issues.push('Razorpay Sandbox mode requires a Key ID starting with "rzp_test_".');
    } else if (environment === 'live' && !keyId.startsWith('rzp_live_')) {
      issues.push('Razorpay Live mode requires a Key ID starting with "rzp_live_".');
    }
    if (!keySecret || keySecret.length < 10) issues.push('Missing or invalid Razorpay Key Secret.');
    if (!webhookSecret) warnings.push('Webhook Secret is blank — configure it to enable verified Razorpay webhooks.');
  } else if (params.provider === 'stripe') {
    if (keyId && !validateStripePublishableKeyPrefix(keyId, environment)) {
      issues.push(
        `Stripe ${environment} Publishable Key must start with "${environment === 'sandbox' ? 'pk_test_' : 'pk_live_'}" (do not mix Sandbox and Live keys).`
      );
    }
    if (!keySecret) {
      issues.push('Missing Stripe Secret Key.');
    } else if (keySecret.startsWith('pk_')) {
      issues.push('A Publishable Key (pk_...) was pasted into the Stripe Secret Key field. Paste your Secret Key (sk_... or rk_...) instead.');
    } else if (!validateStripeKeyPrefix(keySecret, environment)) {
      issues.push(`Stripe ${environment} secret key must start with ${environment === 'sandbox' ? 'sk_test_ or rk_test_' : 'sk_live_ or rk_live_'}.`);
    }
    if (!webhookSecret) {
      warnings.push('Stripe webhook signing secret (whsec_) is blank — automatic webhook confirmation will stay blocked until added.');
    } else if (!webhookSecret.startsWith('whsec_')) {
      warnings.push('Stripe webhook signing secret normally starts with "whsec_". Verify it from Stripe Dashboard → Developers → Webhooks.');
    }
  } else if (params.provider === 'cashfree') {
    if (!keyId) issues.push('Missing Cashfree App / Client ID.');
    if (!keySecret) issues.push('Missing Cashfree Client Secret.');
    if (!webhookSecret) warnings.push('Cashfree webhook secret is blank.');
  } else if (params.provider === 'payu') {
    if (!keyId) issues.push('Missing PayU Merchant Key.');
    if (!keySecret) issues.push('Missing PayU Merchant Salt.');
  } else if (params.provider === 'paypal') {
    if (!keyId) issues.push('Missing PayPal Client ID.');
    if (!keySecret) issues.push('Missing PayPal Client Secret.');
    if (!webhookSecret) warnings.push('PayPal Webhook ID is blank — remote webhook verification will be disabled.');
  } else if (params.provider === 'upi_qr') {
    const vpa = typeof publicConfig.vpa === 'string' ? publicConfig.vpa.trim() : keyId.trim();
    if (!vpa || !/^[a-zA-Z0-9._-]{2,256}@[a-zA-Z]{2,64}$/.test(vpa)) {
      issues.push('Enter a valid UPI ID / VPA (e.g. bizvoxa@ybl).');
    }
  } else if (params.provider === 'bank_transfer') {
    const requiredFields = ['accountHolder', 'bankName', 'accountNumber', 'ifscCode', 'branchName'] as const;
    for (const f of requiredFields) {
      const val = typeof publicConfig[f] === 'string' ? publicConfig[f].trim() : '';
      if (!val) issues.push(`Missing bank transfer field: ${f}.`);
    }
  } else if (params.provider === 'cash') {
    if (!keyId.trim() && !(typeof publicConfig.instructions === 'string' && publicConfig.instructions.trim())) {
      warnings.push('Consider adding a branch/counter code or customer cash instructions.');
    }
  }

  if (spec.requiresWebhook && webhookSecret && webhookSecret.length < 6) {
    warnings.push('Webhook secret looks unusually short (< 6 chars).');
  }

  return { valid: issues.length === 0, issues, warnings };
}

function fetchWithTimeout(timeoutMs = 15_000): typeof fetch {
  return async (input, init) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      return await fetch(input, { ...init, signal: controller.signal });
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        throw new GatewayDiagnosticError(
          'TIMEOUT',
          'The payment gateway took too long to respond. Please retry in a moment.',
          `Gateway HTTP request timed out after ${timeoutMs}ms`,
          504,
          true
        );
      }
      throw new GatewayDiagnosticError(
        'NETWORK_ERROR',
        'Unable to connect to the payment gateway right now. Please retry shortly.',
        err instanceof Error ? err.message : 'Network error',
        502,
        true
      );
    } finally {
      clearTimeout(timer);
    }
  };
}

/**
 * Creates a REAL checkout session / order against the configured gateway's official API.
 * Throws `GatewayDiagnosticError` with safe user copy + admin diagnostics on ANY issue.
 */
export async function createRealCheckoutSession(params: {
  conn: DecryptedConnectionRow;
  referenceId: string;
  amountMinor: number;
  currency: string;
  description: string;
  customerName: string;
  customerEmail?: string;
  customerPhone?: string;
  callbackUrl: string;
  cancelUrl: string;
  idempotencyKey: string;
  decimalDigits?: number;
  fetchImpl?: typeof fetch;
}): Promise<CheckoutSessionResult> {
  const { conn } = params;
  const spec = GATEWAY_REGISTRY[conn.provider];
  if (!spec || spec.isOffline) {
    throw new GatewayDiagnosticError(
      'UNSUPPORTED_PROVIDER',
      'This payment method uses manual verification and does not create an online checkout session.',
      `Provider ${conn.provider} is offline/manual.`,
      400,
      false
    );
  }
  if (!conn.is_active) {
    throw new GatewayDiagnosticError(
      'CONFIGURATION_INVALID',
      'This payment gateway is currently disabled. Please choose another payment method.',
      `Gateway connection ${conn.id} is inactive.`,
      409,
      false
    );
  }
  if (!Number.isInteger(params.amountMinor) || params.amountMinor <= 0) {
    throw new GatewayDiagnosticError(
      'INVALID_AMOUNT',
      'Payable amount must be greater than zero.',
      `Invalid amountMinor=${params.amountMinor}`,
      400,
      false
    );
  }

  const keyIdDec = safeDecrypt(conn.key_id_enc);
  const keySecDec = safeDecrypt(conn.key_secret_enc);
  const whDec = safeDecrypt(conn.webhook_secret_enc);
  if (!keyIdDec.ok || !keySecDec.ok || !whDec.ok) {
    throw new GatewayDiagnosticError(
      'CONFIGURATION_INVALID',
      'This payment gateway is misconfigured and cannot process payments yet. Please contact support or choose another method.',
      `Secret decryption failed for ${conn.provider} (${conn.id}). Check ENCRYPTION_KEY / ENCRYPTION_KEYS.`,
      500,
      false
    );
  }

  const validation = validateGatewayConfiguration({
    provider: conn.provider,
    environment: conn.environment,
    keyId: keyIdDec.value,
    keySecret: keySecDec.value,
    webhookSecret: whDec.value,
    publicConfig: conn.public_config ?? {},
  });
  if (!validation.valid) {
    throw new GatewayDiagnosticError(
      'CONFIGURATION_INVALID',
      `${spec.name} is not fully configured yet by the administrator. Please select another payment method (e.g. UPI / QR or Bank Transfer) or try again after configuration is fixed.`,
      validation.issues.join(' '),
      422,
      false
    );
  }

  const fetchImpl = params.fetchImpl ?? fetchWithTimeout(15_000);
  const expiresAtIso = new Date(Date.now() + 30 * 60_000).toISOString();

  try {
    if (conn.provider === 'payglocal') {
      const pg = parsePayGlocalCreds({
        rawKeyId: keyIdDec.value,
        rawSecret: keySecDec.value,
        webhookSecret: whDec.value,
        publicConfig: conn.public_config ?? {},
        environment: conn.environment,
      });
      const adapter = new PayGlocalAdapter(
        {
          merchantId: pg.merchantId,
          keyId: pg.keyId,
          privateKeyPem: pg.privateKeyPem,
          encryptionMode: pg.encryptionMode,
          publicKeyId: pg.publicKeyId || undefined,
          payglocalPublicKeyPem: pg.payglocalPublicKeyPem || undefined,
          webhookMode: pg.webhookMode,
          webhookPublicKeyPem: pg.webhookPublicKeyPem || undefined,
          webhookSecret: pg.webhookSecret || undefined,
          defaultCountry: pg.defaultCountry,
          environment: conn.environment,
        },
        fetchImpl
      );
      const res = await adapter.initiatePayCollect({
        merchantTxnId: params.referenceId,
        merchantUniqueId: params.idempotencyKey,
        amountMinor: params.amountMinor,
        currency: params.currency,
        decimalDigits: params.decimalDigits ?? 2,
        callbackUrl: params.callbackUrl,
        customerEmail: params.customerEmail,
        customerName: params.customerName,
        customerPhone: params.customerPhone,
        countryIso3: pg.defaultCountry,
      });
      if (!res.redirectUrl || !res.gid) {
        throw new GatewayDiagnosticError(
          'SESSION_FAILED',
          'PayGlocal did not return a valid checkout URL. Please retry or use another method.',
          'PayGlocal initiatePayCollect returned empty gid or redirectUrl.',
          502,
          true
        );
      }
      return {
        checkoutMode: 'redirect',
        providerReferenceId: res.gid,
        checkoutUrl: res.redirectUrl,
        gatewayPayloadMeta: {
          provider: 'payglocal',
          environment: conn.environment,
          gid: res.gid,
          statusUrl: res.statusUrl,
        },
        expiresAtIso,
      };
    }

    if (conn.provider === 'razorpay') {
      const adapter = new RazorpayAdapter(
        { keyId: keyIdDec.value, keySecret: keySecDec.value, webhookSecret: whDec.value },
        fetchImpl
      );
      const order = await adapter.createOrder({
        amountMinor: params.amountMinor,
        currency: params.currency,
        receipt: params.referenceId,
        notes: {
          reference_id: params.referenceId,
          description: params.description.slice(0, 120),
        },
      });
      return {
        checkoutMode: 'razorpay_modal',
        providerReferenceId: order.orderId,
        checkoutUrl: null,
        gatewayPayloadMeta: {
          provider: 'razorpay',
          environment: conn.environment,
          razorpayKeyId: keyIdDec.value, // Publishable Key ID ONLY — NEVER keySecret!
          razorpayOrderId: order.orderId,
          amountMinor: order.amountMinor,
          currency: order.currency,
          businessName: 'BizVoxa',
          description: params.description.slice(0, 120),
          prefillName: params.customerName,
          prefillEmail: params.customerEmail ?? '',
          prefillContact: params.customerPhone ?? '',
        },
        expiresAtIso,
      };
    }

    if (conn.provider === 'cashfree') {
      const adapter = new CashfreeAdapter(
        {
          clientId: keyIdDec.value,
          clientSecret: keySecDec.value,
          webhookSecret: whDec.value,
          environment: conn.environment,
        },
        fetchImpl
      );
      const link = await adapter.createPaymentLink({
        linkId: params.referenceId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 48),
        amountMinor: params.amountMinor,
        currency: params.currency,
        purpose: params.description.slice(0, 120),
        customerName: params.customerName,
        customerPhone: params.customerPhone?.replace(/\D/g, '').slice(-10) || '9999999999',
        customerEmail: params.customerEmail,
        expiryIso: expiresAtIso,
        returnUrl: params.callbackUrl,
      });
      if (!link.shortUrl) {
        throw new GatewayDiagnosticError(
          'SESSION_FAILED',
          'Cashfree did not return a checkout link. Please retry.',
          'Cashfree createPaymentLink returned empty link_url.',
          502,
          true
        );
      }
      return {
        checkoutMode: 'redirect',
        providerReferenceId: link.providerLinkId,
        checkoutUrl: link.shortUrl,
        gatewayPayloadMeta: {
          provider: 'cashfree',
          environment: conn.environment,
          linkId: link.providerLinkId,
          linkQrCode: link.linkQrCode ?? null,
        },
        expiresAtIso,
      };
    }

    if (conn.provider === 'payu') {
      const adapter = new PayUAdapter(
        { merchantKey: keyIdDec.value, merchantSalt: keySecDec.value, environment: conn.environment },
        fetchImpl
      );
      const fields = adapter.buildPaymentFormFields({
        txnId: params.referenceId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 25),
        amountMinor: params.amountMinor,
        productInfo: params.description.replace(/[^a-zA-Z0-9 ._-]/g, ' ').slice(0, 90),
        firstName: params.customerName.split(/\s+/)[0]?.slice(0, 40) || 'Customer',
        email: params.customerEmail || 'Support@BizVoxa.Top',
        phone: params.customerPhone,
        surl: params.callbackUrl,
        furl: params.cancelUrl,
        udf1: params.referenceId,
      });
      return {
        checkoutMode: 'payu_form',
        providerReferenceId: fields.txnid,
        checkoutUrl: adapter.checkoutUrl,
        gatewayPayloadMeta: {
          provider: 'payu',
          environment: conn.environment,
          actionUrl: adapter.checkoutUrl,
          fields,
        },
        expiresAtIso,
      };
    }

    if (conn.provider === 'stripe') {
      const adapter = new StripeAdapter(
        { secretKey: keySecDec.value, webhookSecret: whDec.value, environment: conn.environment },
        fetchImpl
      );
      const session = await adapter.createCheckoutSession({
        amountMinor: params.amountMinor,
        currency: params.currency,
        productName: params.description.slice(0, 120),
        referenceId: params.referenceId,
        successUrl: params.callbackUrl,
        cancelUrl: params.cancelUrl,
        customerEmail: params.customerEmail,
        idempotencyKey: params.idempotencyKey,
      });
      if (!session.url) {
        throw new GatewayDiagnosticError(
          'SESSION_FAILED',
          'Stripe did not return a checkout session URL.',
          'Stripe createCheckoutSession returned empty url.',
          502,
          true
        );
      }
      return {
        checkoutMode: 'redirect',
        providerReferenceId: session.sessionId,
        checkoutUrl: session.url,
        gatewayPayloadMeta: { provider: 'stripe', environment: conn.environment, sessionId: session.sessionId },
        expiresAtIso,
      };
    }

    if (conn.provider === 'paypal') {
      if (params.currency.toUpperCase() === 'INR') {
        throw new GatewayDiagnosticError(
          'CURRENCY_UNSUPPORTED',
          'PayPal does not support domestic INR checkout for Indian merchants. Please switch currency to USD/EUR/GBP or pick Razorpay / UPI / Bank Transfer.',
          'PayPal India blocks domestic INR-to-INR merchant orders.',
          422,
          false
        );
      }
      const adapter = new PayPalAdapter(
        {
          clientId: keyIdDec.value,
          clientSecret: keySecDec.value,
          webhookId: whDec.value,
          environment: conn.environment,
        },
        fetchImpl
      );
      const order = await adapter.createOrder({
        amountMinor: params.amountMinor,
        currency: params.currency,
        referenceId: params.referenceId,
        description: params.description.slice(0, 120),
        returnUrl: params.callbackUrl,
        cancelUrl: params.cancelUrl,
        idempotencyKey: params.idempotencyKey,
      });
      if (!order.approvalUrl) {
        throw new GatewayDiagnosticError(
          'SESSION_FAILED',
          'PayPal did not return an approval redirect URL.',
          'PayPal createOrder missing approve link.',
          502,
          true
        );
      }
      return {
        checkoutMode: 'redirect',
        providerReferenceId: order.orderId,
        checkoutUrl: order.approvalUrl,
        gatewayPayloadMeta: { provider: 'paypal', environment: conn.environment, orderId: order.orderId },
        expiresAtIso,
      };
    }

    throw new GatewayDiagnosticError(
      'UNSUPPORTED_PROVIDER',
      'Unsupported payment gateway.',
      `Unhandled provider: ${conn.provider}`,
      400,
      false
    );
  } catch (err) {
    if (err instanceof GatewayDiagnosticError) throw err;
    const rawMsg = err instanceof Error ? err.message : 'Unknown gateway error';
    const isProviderErr = err instanceof ProviderHttpError;
    const isCrossBorder = /cross[- ]border/i.test(rawMsg);
    const isCurrencyNotEnabled =
      isCrossBorder ||
      /currency\s+[a-z]{3}\s+is not enabled|currency not enabled|currency not supported|unsupported.*curr|invalid.*currency/i.test(rawMsg);
    const isNoPaymentMethods = /no valid payment method types|activated payment methods/i.test(rawMsg);
    const isChargesDisabled = /charges_enabled|account cannot currently make live charges|cannot accept payments/i.test(rawMsg);
    const isAuth =
      (isProviderErr && (err.httpStatus === 401 || err.httpStatus === 403)) ||
      /HTTP 401|HTTP 403|unauthor|authenticat|invalid.*key|signature/i.test(rawMsg);

    if (isCurrencyNotEnabled) {
      const cur = params.currency.toUpperCase();
      const switchHint =
        cur !== 'INR' && ['cashfree', 'razorpay', 'payu', 'stripe'].includes(conn.provider)
          ? ` Switch currency to INR (if domestic payments are active) or choose another payment method (e.g. UPI / QR or Bank Transfer).`
          : ` Please choose another payment method.`;
      throw new GatewayDiagnosticError(
        'CURRENCY_UNSUPPORTED',
        isCrossBorder
          ? `${spec.name} is not enabled for cross-border ${cur} payments on this account yet.${switchHint}`
          : `${spec.name} does not have ${cur} enabled on this merchant account.${switchHint}`,
        rawMsg,
        422,
        false
      );
    }
    if (isNoPaymentMethods || isChargesDisabled) {
      throw new GatewayDiagnosticError(
        'CONFIGURATION_INVALID',
        `${spec.name} account is not ready to accept ${params.currency.toUpperCase()} payments yet (payment methods or live charges are disabled in the merchant dashboard). Please pick another payment method or contact Support@BizVoxa.Top.`,
        rawMsg,
        422,
        false
      );
    }
    if (isProviderErr && err.httpStatus === 400) {
      const detail = err.providerMessage ? ` (${err.providerMessage})` : '';
      throw new GatewayDiagnosticError(
        'CONFIGURATION_INVALID',
        `${spec.name} rejected the checkout request for ${params.currency.toUpperCase()}${detail}. Please verify currency/account settings or choose another payment method.`,
        rawMsg,
        422,
        false
      );
    }
    throw new GatewayDiagnosticError(
      isAuth ? 'AUTH_FAILED' : 'SESSION_FAILED',
      isAuth
        ? `${spec.name} rejected the merchant credentials configured by the administrator. Please select another payment method or contact Support@BizVoxa.Top.`
        : `Could not start ${spec.name} checkout right now. Please retry or choose another payment method.`,
      rawMsg,
      isAuth ? 502 : 502,
      !isAuth
    );
  }
}

/**
 * Independent server-side payment status verification across all 6 online gateways.
 * Used on webhook settlement, explicit Check Status, and `/payments/result/[token]`.
 */
export async function verifyGatewayTransactionStatus(params: {
  conn: DecryptedConnectionRow;
  providerReferenceId: string;
  fetchImpl?: typeof fetch;
}): Promise<{ status: PaymentStatus; rawStatus: string; amountMinor: number; currency: string; referenceId: string | null }> {
  const { conn, providerReferenceId } = params;
  const keyId = safeDecrypt(conn.key_id_enc);
  const keySec = safeDecrypt(conn.key_secret_enc);
  const wh = safeDecrypt(conn.webhook_secret_enc);
  if (!keyId.ok || !keySec.ok) {
    throw new GatewayDiagnosticError('CONFIGURATION_INVALID', 'Gateway credentials could not be read.', 'Decryption failed during status check.', 500, false);
  }
  const fetchImpl = params.fetchImpl ?? fetchWithTimeout(12_000);

  if (conn.provider === 'payglocal') {
    const pg = parsePayGlocalCreds({
      rawKeyId: keyId.value,
      rawSecret: keySec.value,
      webhookSecret: wh.value,
      publicConfig: conn.public_config ?? {},
      environment: conn.environment,
    });
    if (pg.issues.length > 0) {
      throw new GatewayDiagnosticError('CONFIGURATION_INVALID', 'PayGlocal configuration invalid.', pg.issues.join(' '), 422, false);
    }
    const adapter = new PayGlocalAdapter(
      { merchantId: pg.merchantId, keyId: pg.keyId, privateKeyPem: pg.privateKeyPem, environment: conn.environment },
      fetchImpl
    );
    const st = await adapter.fetchTransactionStatus(providerReferenceId);
    return { status: st.status, rawStatus: st.rawStatus, amountMinor: st.amountMinor, currency: st.currency, referenceId: st.merchantTxnId };
  }

  if (conn.provider === 'razorpay') {
    const adapter = new RazorpayAdapter({ keyId: keyId.value, keySecret: keySec.value, webhookSecret: wh.value }, fetchImpl);
    if (providerReferenceId.startsWith('order_')) {
      const payments = await adapter.fetchOrderPayments(providerReferenceId);
      const captured = payments.find((p) => p.status === 'captured');
      if (captured) {
        return { status: 'paid', rawStatus: 'captured', amountMinor: captured.amountMinor, currency: captured.currency, referenceId: providerReferenceId };
      }
      const failed = payments.find((p) => p.status === 'failed');
      if (failed) {
        return { status: 'failed', rawStatus: 'failed', amountMinor: failed.amountMinor, currency: failed.currency, referenceId: providerReferenceId };
      }
      return { status: 'pending', rawStatus: payments[0]?.status ?? 'created', amountMinor: 0, currency: 'INR', referenceId: providerReferenceId };
    }
    const st = await adapter.fetchPaymentStatus(providerReferenceId);
    const norm: PaymentStatus =
      st.status === 'captured' ? 'paid' : st.status === 'failed' ? 'failed' : st.status === 'authorized' ? 'authorized' : 'pending';
    return { status: norm, rawStatus: st.status, amountMinor: st.amountMinor, currency: st.currency, referenceId: st.referenceId };
  }

  if (conn.provider === 'cashfree') {
    const adapter = new CashfreeAdapter(
      { clientId: keyId.value, clientSecret: keySec.value, webhookSecret: wh.value, environment: conn.environment },
      fetchImpl
    );
    const st = await adapter.fetchPaymentLinkStatus(providerReferenceId);
    const raw = st.status.toUpperCase();
    const norm: PaymentStatus =
      raw === 'PAID' ? 'paid' : raw === 'EXPIRED' ? 'expired' : raw === 'CANCELLED' ? 'cancelled' : 'pending';
    return { status: norm, rawStatus: st.status, amountMinor: st.amountMinor, currency: st.currency, referenceId: st.referenceId };
  }

  if (conn.provider === 'payu') {
    const adapter = new PayUAdapter(
      { merchantKey: keyId.value, merchantSalt: keySec.value, environment: conn.environment },
      fetchImpl
    );
    const st = await adapter.verifyPaymentStatus(providerReferenceId);
    const raw = st.status.toLowerCase();
    const norm: PaymentStatus =
      raw === 'success' ? 'paid' : raw === 'failure' || raw === 'failed' ? 'failed' : raw === 'not_found' ? 'pending' : 'pending';
    return { status: norm, rawStatus: st.status, amountMinor: st.amountMinor, currency: st.currency, referenceId: st.referenceId };
  }

  if (conn.provider === 'stripe') {
    const adapter = new StripeAdapter({ secretKey: keySec.value, webhookSecret: wh.value, environment: conn.environment }, fetchImpl);
    const st = await adapter.fetchSessionStatus(providerReferenceId);
    const norm: PaymentStatus = st.status === 'paid' ? 'paid' : st.status === 'expired' ? 'expired' : 'pending';
    return { status: norm, rawStatus: st.status, amountMinor: st.amountMinor, currency: st.currency, referenceId: st.referenceId };
  }

  if (conn.provider === 'paypal') {
    const adapter = new PayPalAdapter(
      { clientId: keyId.value, clientSecret: keySec.value, webhookId: wh.value, environment: conn.environment },
      fetchImpl
    );
    const st = await adapter.fetchOrderStatus(providerReferenceId);
    const norm: PaymentStatus = st.status === 'paid' ? 'paid' : st.status === 'voided' ? 'cancelled' : 'pending';
    return { status: norm, rawStatus: st.status, amountMinor: st.amountMinor, currency: st.currency, referenceId: st.referenceId };
  }

  throw new GatewayDiagnosticError('UNSUPPORTED_PROVIDER', 'Manual methods require human verification.', `Cannot auto-verify ${conn.provider}`, 400, false);
}

/**
 * Live credential & connectivity health check for Super Admin / Tenant consoles.
 * NEVER marks a gateway `operational` merely because credentials were saved!
 */
export async function testGatewayConnection(
  conn: DecryptedConnectionRow,
  fetchImpl: typeof fetch = fetchWithTimeout(10_000)
): Promise<GatewayHealthResult> {
  const started = Date.now();
  const checkedAt = new Date().toISOString();
  const keyId = safeDecrypt(conn.key_id_enc);
  const keySec = safeDecrypt(conn.key_secret_enc);
  const wh = safeDecrypt(conn.webhook_secret_enc);
  const webhookConfigured = Boolean(
    (wh.ok && wh.value.trim().length > 0) ||
      (conn.provider === 'payglocal' &&
        typeof conn.public_config?.webhookPublicKeyPem === 'string' &&
        conn.public_config.webhookPublicKeyPem.trim().length > 0)
  );

  if (!keyId.ok || !keySec.ok || !wh.ok) {
    return {
      healthStatus: 'configuration_invalid',
      ok: false,
      code: 'DECRYPTION_FAILED',
      summary: 'Stored credentials failed decryption (check ENCRYPTION_KEY / ENCRYPTION_KEYS).',
      details: [keyId.error, keySec.error, wh.error].filter((x): x is string => Boolean(x)),
      environment: conn.environment,
      webhookConfigured: false,
      latencyMs: Date.now() - started,
      checkedAt,
    };
  }

  const validation = validateGatewayConfiguration({
    provider: conn.provider,
    environment: conn.environment,
    keyId: keyId.value,
    keySecret: keySec.value,
    webhookSecret: wh.value,
    publicConfig: conn.public_config ?? {},
  });

  if (!validation.valid) {
    return {
      healthStatus: 'configuration_invalid',
      ok: false,
      code: 'CONFIGURATION_INVALID',
      summary: `${GATEWAY_REGISTRY[conn.provider].name} credentials are incomplete or invalid.`,
      details: [...validation.issues, ...validation.warnings],
      environment: conn.environment,
      webhookConfigured,
      latencyMs: Date.now() - started,
      checkedAt,
    };
  }

  if (GATEWAY_REGISTRY[conn.provider].isOffline) {
    return {
      healthStatus: 'operational',
      ok: true,
      code: 'OFFLINE_READY',
      summary: `${GATEWAY_REGISTRY[conn.provider].name} details validated and ready for manual collection.`,
      details: validation.warnings,
      environment: 'live',
      webhookConfigured: false,
      latencyMs: Date.now() - started,
      checkedAt,
    };
  }

  try {
    if (conn.provider === 'razorpay') {
      const auth = `Basic ${Buffer.from(`${keyId.value}:${keySec.value}`, 'utf8').toString('base64')}`;
      const res = await fetchImpl('https://api.razorpay.com/v1/orders?count=1', { headers: { authorization: auth } });
      if (res.status === 401 || res.status === 403) {
        return {
          healthStatus: 'configuration_invalid',
          ok: false,
          code: 'AUTH_FAILED',
          summary: 'Razorpay rejected Key ID / Key Secret (HTTP ' + res.status + ').',
          details: ['Verify your Key ID and Key Secret match the selected mode.', ...validation.warnings],
          environment: conn.environment,
          webhookConfigured,
          latencyMs: Date.now() - started,
          checkedAt,
        };
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return {
        healthStatus: webhookConfigured ? 'operational' : 'connected',
        ok: true,
        code: webhookConfigured ? 'OPERATIONAL' : 'CONNECTED_NO_WEBHOOK',
        summary: webhookConfigured
          ? `Razorpay ${conn.environment} API authenticated & webhook secret set.`
          : `Razorpay ${conn.environment} API authenticated, but webhook secret is blank.`,
        details: validation.warnings,
        environment: conn.environment,
        webhookConfigured,
        latencyMs: Date.now() - started,
        checkedAt,
      };
    }

    if (conn.provider === 'stripe') {
      const adapter = new StripeAdapter(
        { secretKey: keySec.value, webhookSecret: wh.value, environment: conn.environment },
        fetchImpl
      );
      try {
        const acct = await adapter.fetchAccountHealth();
        const details: string[] = [...validation.warnings];
        if (acct.country === 'IN' && acct.defaultCurrency === 'INR') {
          details.push(
            'India Stripe account detected (default INR): non-INR cross-border currencies require Stripe export/cross-border approval in Dashboard → Settings.'
          );
        }
        if (acct.currentlyDueCount > 0) {
          details.push(`${acct.currentlyDueCount} Stripe verification requirement(s) currently due in Dashboard.`);
        }
        if (!acct.chargesEnabled) {
          return {
            healthStatus: 'configuration_invalid',
            ok: false,
            code: 'CHARGES_DISABLED',
            summary: `Stripe ${conn.environment} key authenticated (${acct.country || 'unknown'}/${acct.defaultCurrency}), but CHARGES ARE DISABLED (charges_enabled: false, payouts_enabled: ${acct.payoutsEnabled}). Complete account activation & enable payment methods in Stripe Dashboard before enabling checkout.`,
            details,
            environment: conn.environment,
            webhookConfigured,
            latencyMs: Date.now() - started,
            checkedAt,
          };
        }
        return {
          healthStatus: webhookConfigured ? 'operational' : 'connected',
          ok: true,
          code: webhookConfigured ? 'OPERATIONAL' : 'CONNECTED_NO_WEBHOOK',
          summary: webhookConfigured
            ? `Stripe ${conn.environment} account ready (${acct.country}/${acct.defaultCurrency}, charges enabled) & webhook secret set.`
            : `Stripe ${conn.environment} account ready (${acct.country}/${acct.defaultCurrency}, charges enabled), but webhook secret (whsec_) is blank.`,
          details,
          environment: conn.environment,
          webhookConfigured,
          latencyMs: Date.now() - started,
          checkedAt,
        };
      } catch (stripeErr) {
        if (stripeErr instanceof StripeApiError && (stripeErr.httpStatus === 401 || stripeErr.httpStatus === 403)) {
          return {
            healthStatus: 'configuration_invalid',
            ok: false,
            code: 'AUTH_FAILED',
            summary: stripeErr.message,
            details: ['Check Sandbox vs Live secret key and restricted key permissions.', ...validation.warnings],
            environment: conn.environment,
            webhookConfigured,
            latencyMs: Date.now() - started,
            checkedAt,
          };
        }
        throw stripeErr;
      }
    }

    if (conn.provider === 'paypal') {
      const host = conn.environment === 'live' ? 'https://api-m.paypal.com' : 'https://api-m.sandbox.paypal.com';
      const basic = Buffer.from(`${keyId.value}:${keySec.value}`, 'utf8').toString('base64');
      const res = await fetchImpl(`${host}/v1/oauth2/token`, {
        method: 'POST',
        headers: { authorization: `Basic ${basic}`, 'content-type': 'application/x-www-form-urlencoded' },
        body: 'grant_type=client_credentials',
      });
      if (res.status === 401 || res.status === 403) {
        return {
          healthStatus: 'configuration_invalid',
          ok: false,
          code: 'AUTH_FAILED',
          summary: `PayPal rejected Client ID / Secret (HTTP ${res.status}).`,
          details: ['Check Sandbox vs Live credentials.', ...validation.warnings],
          environment: conn.environment,
          webhookConfigured,
          latencyMs: Date.now() - started,
          checkedAt,
        };
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return {
        healthStatus: webhookConfigured ? 'operational' : 'connected',
        ok: true,
        code: webhookConfigured ? 'OPERATIONAL' : 'CONNECTED_NO_WEBHOOK',
        summary: `PayPal ${conn.environment} OAuth2 token issued successfully.`,
        details: validation.warnings,
        environment: conn.environment,
        webhookConfigured,
        latencyMs: Date.now() - started,
        checkedAt,
      };
    }

    if (conn.provider === 'cashfree') {
      const host = conn.environment === 'live' ? 'https://api.cashfree.com/pg' : 'https://sandbox.cashfree.com/pg';
      const res = await fetchImpl(`${host}/links/bvx_health_probe`, {
        headers: {
          'x-client-id': keyId.value,
          'x-client-secret': keySec.value,
          'x-api-version': '2023-08-01',
        },
      });
      if (res.status === 401 || res.status === 403) {
        return {
          healthStatus: 'configuration_invalid',
          ok: false,
          code: 'AUTH_FAILED',
          summary: `Cashfree rejected App ID / Secret (HTTP ${res.status}).`,
          details: validation.warnings,
          environment: conn.environment,
          webhookConfigured,
          latencyMs: Date.now() - started,
          checkedAt,
        };
      }
      if (res.status !== 200 && res.status !== 404 && res.status !== 400) {
        throw new Error(`HTTP ${res.status}`);
      }
      return {
        healthStatus: webhookConfigured ? 'operational' : 'connected',
        ok: true,
        code: webhookConfigured ? 'OPERATIONAL' : 'CONNECTED_NO_WEBHOOK',
        summary: `Cashfree ${conn.environment} API authenticated (probe HTTP ${res.status}).`,
        details: [
          'Cashfree accounts enable INR by default; international currencies (e.g. USD/EUR/GBP) require International Payments activation in Cashfree Dashboard.',
          ...validation.warnings,
        ],
        environment: conn.environment,
        webhookConfigured,
        latencyMs: Date.now() - started,
        checkedAt,
      };
    }

    if (conn.provider === 'payglocal') {
      const pg = parsePayGlocalCreds({
        rawKeyId: keyId.value,
        rawSecret: keySec.value,
        webhookSecret: wh.value,
        publicConfig: conn.public_config ?? {},
        environment: conn.environment,
      });
      const adapter = new PayGlocalAdapter(
        { merchantId: pg.merchantId, keyId: pg.keyId, privateKeyPem: pg.privateKeyPem, environment: conn.environment },
        fetchImpl
      );
      try {
        await adapter.fetchTransactionStatus('gl-health-probe-nonexistent');
      } catch (probeErr) {
        const msg = probeErr instanceof Error ? probeErr.message : '';
        if (/HTTP 401|HTTP 403/.test(msg)) {
          return {
            healthStatus: 'configuration_invalid',
            ok: false,
            code: 'AUTH_FAILED',
            summary: `PayGlocal ${conn.environment} rejected the JWS signature / Merchant ID / KID (${msg}).`,
            details: ['Confirm MID, KID, RS256 Private Key matches the public key uploaded in PayGlocal Dashboard.', ...validation.warnings],
            environment: conn.environment,
            webhookConfigured,
            latencyMs: Date.now() - started,
            checkedAt,
          };
        }
        // 404 or 400 (transaction not found) proves PayGlocal accepted our host + signed JWS request
        if (/HTTP 404|HTTP 400/.test(msg)) {
          return {
            healthStatus: webhookConfigured ? 'operational' : 'connected',
            ok: true,
            code: webhookConfigured ? 'OPERATIONAL' : 'CONNECTED_NO_WEBHOOK',
            summary: `PayGlocal ${conn.environment} reachable and signed RS256 probe accepted (${msg}).`,
            details: validation.warnings,
            environment: conn.environment,
            webhookConfigured,
            latencyMs: Date.now() - started,
            checkedAt,
          };
        }
        throw probeErr;
      }
      return {
        healthStatus: webhookConfigured ? 'operational' : 'connected',
        ok: true,
        code: 'OPERATIONAL',
        summary: `PayGlocal ${conn.environment} API reachable and JWS authenticated.`,
        details: validation.warnings,
        environment: conn.environment,
        webhookConfigured,
        latencyMs: Date.now() - started,
        checkedAt,
      };
    }

    if (conn.provider === 'payu') {
      const adapter = new PayUAdapter(
        { merchantKey: keyId.value, merchantSalt: keySec.value, environment: conn.environment },
        fetchImpl
      );
      const st = await adapter.verifyPaymentStatus('bvxhealthprobe');
      return {
        healthStatus: 'connected',
        ok: true,
        code: 'CONNECTED',
        summary: `PayU ${conn.environment} verify_payment endpoint reachable (status: ${st.status}).`,
        details: validation.warnings,
        environment: conn.environment,
        webhookConfigured,
        latencyMs: Date.now() - started,
        checkedAt,
      };
    }

    return {
      healthStatus: 'disconnected',
      ok: false,
      code: 'UNSUPPORTED_PROVIDER',
      summary: 'No health probe defined for this provider.',
      details: [],
      environment: conn.environment,
      webhookConfigured,
      latencyMs: Date.now() - started,
      checkedAt,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Connectivity test failed';
    return {
      healthStatus: 'error',
      ok: false,
      code: err instanceof GatewayDiagnosticError ? err.code : 'NETWORK_ERROR',
      summary: `Could not verify ${GATEWAY_REGISTRY[conn.provider].name} connectivity: ${msg}`,
      details: validation.warnings,
      environment: conn.environment,
      webhookConfigured,
      latencyMs: Date.now() - started,
      checkedAt,
    };
  }
}
