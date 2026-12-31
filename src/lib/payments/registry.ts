/**
 * Unified Registry for All 7 BizVoxa Payment Gateway Options.
 * Reused identically by BOTH:
 * - System A: Platform / Super Admin billing (`platform_payment_provider_connections`)
 * - System B: Tenant / Company billing (`payment_provider_connections`)
 *
 * Honest disclosures: never assumes every gateway supports every country,
 * currency, dynamic QR, or automated onboarding model.
 */

import type { PaymentProvider, ProviderCapabilities } from './adapter';

export interface GatewaySpec {
  readonly id: PaymentProvider;
  readonly name: string;
  readonly market: 'india_and_intl' | 'india' | 'international' | 'offline';
  readonly isOffline: boolean;
  readonly supportsSandbox: boolean;
  readonly requiresWebhook: boolean;
  readonly webhookScheme: string;
  readonly capabilities: ProviderCapabilities;
  readonly eligibilityNote: string;
  readonly credentialLabels: {
    keyIdLabel: string;
    keySecretLabel: string;
    webhookSecretLabel: string;
  };
}

export const ALL_PAYMENT_PROVIDERS: readonly PaymentProvider[] = [
  'razorpay',
  'cashfree',
  'payu',
  'payglocal',
  'stripe',
  'paypal',
  'upi_qr',
  'bank_transfer',
  'cash',
] as const;

export const GATEWAY_REGISTRY: Record<PaymentProvider, GatewaySpec> = {
  razorpay: {
    id: 'razorpay',
    name: 'Razorpay',
    market: 'india_and_intl',
    isOffline: false,
    supportsSandbox: true,
    requiresWebhook: true,
    webhookScheme: 'HMAC-SHA256 hex (x-razorpay-signature over raw body)',
    capabilities: { paymentLinks: true, dynamicQr: true, partialPayments: true, refunds: true, cancelLink: true },
    eligibilityNote: 'India-first (UPI, cards, netbanking, dynamic QR). Merchant KYC & QR API activation required per account.',
    credentialLabels: { keyIdLabel: 'Key ID (rzp_test_/rzp_live_)', keySecretLabel: 'Key Secret', webhookSecretLabel: 'Webhook Secret' },
  },
  cashfree: {
    id: 'cashfree',
    name: 'Cashfree Payments',
    market: 'india_and_intl',
    isOffline: false,
    supportsSandbox: true,
    requiresWebhook: true,
    webhookScheme: 'Timestamped base64 HMAC-SHA256 (x-webhook-signature + x-webhook-timestamp)',
    capabilities: { paymentLinks: true, dynamicQr: true, partialPayments: true, refunds: true, cancelLink: true },
    eligibilityNote: 'India-first links & QR with sandbox/live host isolation. Requires merchant onboarding & link API activation.',
    credentialLabels: { keyIdLabel: 'App / Client ID', keySecretLabel: 'Client Secret', webhookSecretLabel: 'Webhook Secret' },
  },
  payu: {
    id: 'payu',
    name: 'PayU',
    market: 'india',
    isOffline: false,
    supportsSandbox: true,
    requiresWebhook: true,
    webhookScheme: 'SHA-512 reverse hash + server verify_payment reconciliation',
    capabilities: { paymentLinks: true, dynamicQr: false, partialPayments: false, refunds: true, cancelLink: false },
    eligibilityNote: 'India merchant hosted checkout & verify_payment API. Dynamic UPI QR not enabled in default adapter.',
    credentialLabels: { keyIdLabel: 'Merchant Key', keySecretLabel: 'Merchant Salt', webhookSecretLabel: 'Webhook Signing Secret (optional HMAC)' },
  },
  payglocal: {
    id: 'payglocal',
    name: 'PayGlocal',
    market: 'india_and_intl',
    isOffline: false,
    supportsSandbox: true,
    requiresWebhook: true,
    webhookScheme: 'RS256 JWS (x-gl-webhook-token via WEBHOOK_RSA_JWS) or HMAC-SHA256 (x-gl-digest)',
    capabilities: { paymentLinks: true, dynamicQr: false, partialPayments: false, refunds: true, cancelLink: false },
    eligibilityNote: 'India & cross-border PayCollect hosted checkout (gcc.uat.payglocal.in / gcc.prod.payglocal.in). Requires MID, RSA Private Key ID (KID), RS256 Private Key PEM, optional PayGlocal Certificate (for JWE), and Webhook JWS Public Key or HMAC Secret.',
    credentialLabels: { keyIdLabel: 'Merchant ID (MID)', keySecretLabel: 'Merchant RS256 Private Key (PEM)', webhookSecretLabel: 'Webhook HMAC Secret (x-gl-digest)' },
  },
  upi_qr: {
    id: 'upi_qr',
    name: 'UPI / QR Code / VPA (Manual Verification)',
    market: 'offline',
    isOffline: true,
    supportsSandbox: false,
    requiresWebhook: false,
    webhookScheme: 'Manual human UTR & proof verification required (zero screenshot auto-approval)',
    capabilities: { paymentLinks: false, dynamicQr: false, partialPayments: true, refunds: false, cancelLink: false },
    eligibilityNote: 'Configure your UPI ID/VPA and upload a PNG/JPEG/WebP QR code. Payments stay OFFLINE_AWAITING_VERIFICATION until authorized staff approves.',
    credentialLabels: { keyIdLabel: 'UPI ID / VPA (e.g. bizvoxa@upi)', keySecretLabel: 'Payee Display Name', webhookSecretLabel: 'Optional Branch / Reference Note' },
  },
  stripe: {
    id: 'stripe',
    name: 'Stripe',
    market: 'india_and_intl',
    isOffline: false,
    supportsSandbox: true,
    requiresWebhook: true,
    webhookScheme: 'Stripe-Signature (t=...,v1=...) HMAC-SHA256 + 5m replay window',
    capabilities: { paymentLinks: true, dynamicQr: false, partialPayments: false, refunds: true, cancelLink: true },
    eligibilityNote: 'Global cards & Checkout Sessions. In India, direct merchant onboarding is invite/export-compliance gated.',
    credentialLabels: { keyIdLabel: 'Publishable Key (pk_test_/pk_live_)', keySecretLabel: 'Secret Key (sk_test_/sk_live_)', webhookSecretLabel: 'Webhook Signing Secret (whsec_)' },
  },
  paypal: {
    id: 'paypal',
    name: 'PayPal',
    market: 'international',
    isOffline: false,
    supportsSandbox: true,
    requiresWebhook: true,
    webhookScheme: 'PayPal Orders v2 OAuth + /v1/notifications/verify-webhook-signature',
    capabilities: { paymentLinks: true, dynamicQr: false, partialPayments: false, refunds: true, cancelLink: false },
    eligibilityNote: 'International cross-border currencies (USD/EUR/GBP). Domestic INR-to-INR collection is NOT supported by PayPal India.',
    credentialLabels: { keyIdLabel: 'Client ID', keySecretLabel: 'Client Secret', webhookSecretLabel: 'Webhook ID' },
  },
  bank_transfer: {
    id: 'bank_transfer',
    name: 'Direct Bank Transfer (NEFT / RTGS / IMPS / UPI)',
    market: 'offline',
    isOffline: true,
    supportsSandbox: false,
    requiresWebhook: false,
    webhookScheme: 'Manual human finance verification required (zero screenshot auto-approval)',
    capabilities: { paymentLinks: false, dynamicQr: false, partialPayments: true, refunds: false, cancelLink: false },
    eligibilityNote: 'Always remains OFFLINE_AWAITING_VERIFICATION until authorized staff confirms receipt in the bank statement.',
    credentialLabels: { keyIdLabel: 'Bank Account Number (encrypted at rest)', keySecretLabel: 'IFSC / SWIFT Code (encrypted)', webhookSecretLabel: 'Internal Reference Prefix' },
  },
  cash: {
    id: 'cash',
    name: 'Cash / Pay at Venue',
    market: 'offline',
    isOffline: true,
    supportsSandbox: false,
    requiresWebhook: false,
    webhookScheme: 'Manual authorized counter/staff verification required',
    capabilities: { paymentLinks: false, dynamicQr: false, partialPayments: true, refunds: false, cancelLink: false },
    eligibilityNote: 'Tracks cash-due & counter collection. Subject to configurable max cash threshold & optional dual approval.',
    credentialLabels: { keyIdLabel: 'Branch / Counter Code', keySecretLabel: 'Optional Receipt Prefix', webhookSecretLabel: 'Optional Internal Note' },
  },
};

export function isSupportedProvider(value: string): value is PaymentProvider {
  return (ALL_PAYMENT_PROVIDERS as readonly string[]).includes(value);
}

export function maskSecretHint(value: string | null | undefined): string {
  if (!value) return 'Not configured';
  return '•••••••• (encrypted)';
}
