/**
 * Authoritative Payable Amount Calculator & UPI Payload Validator.
 * Single source of truth ensuring the amount shown on screen and the amount
 * encoded in the dynamic UPI QR code are ALWAYS identical.
 */

import { buildUpiDeepLink, UpiVpaSchema } from './upi-qr';

export interface PayableBreakdown {
  baseMinor: number;
  discountMinor: number;
  taxMinor: number;
  feeMinor: number;
  totalMinor: number;
  currency: string;
  amountMajor: number;
  amountMajorFixed: string;
}

export function computePayableBreakdown(input: {
  baseMinor: number;
  currency: string;
  discountMinor?: number;
  taxRateBps?: number;
  feeMinor?: number;
  decimals?: number;
}): PayableBreakdown {
  const decimals = input.decimals ?? 2;
  const factor = Math.pow(10, decimals);
  const baseMinor = Math.max(0, Math.round(input.baseMinor));
  const discountMinor = Math.min(baseMinor, Math.max(0, Math.round(input.discountMinor ?? 0)));
  const taxableMinor = baseMinor - discountMinor;
  const taxRateBps = Math.max(0, Math.round(input.taxRateBps ?? 0));
  const taxMinor = taxRateBps > 0 ? Math.round((taxableMinor * taxRateBps) / 10_000) : 0;
  const feeMinor = Math.max(0, Math.round(input.feeMinor ?? 0));
  const totalMinor = taxableMinor + taxMinor + feeMinor;
  const amountMajor = totalMinor / factor;

  return {
    baseMinor,
    discountMinor,
    taxMinor,
    feeMinor,
    totalMinor,
    currency: input.currency.toUpperCase(),
    amountMajor,
    amountMajorFixed: amountMajor.toFixed(decimals),
  };
}

export interface ValidatedUpiQrResult {
  ok: boolean;
  error?: string;
  deepLink?: string;
  amountMajorFixed?: string;
}

export function buildValidatedUpiQrPayload(input: {
  vpa: string;
  payeeName: string;
  totalMinor: number;
  currency: string;
  note?: string;
  decimals?: number;
}): ValidatedUpiQrResult {
  const vpaCheck = UpiVpaSchema.safeParse(input.vpa);
  if (!vpaCheck.success) {
    return { ok: false, error: 'Admin has not configured a valid UPI ID / VPA yet.' };
  }
  const currency = input.currency.toUpperCase();
  if (currency !== 'INR') {
    return {
      ok: false,
      error: `UPI QR supports INR payments only. Switch currency to INR or choose an international gateway / Direct Bank Transfer for ${currency}.`,
    };
  }
  if (!Number.isFinite(input.totalMinor) || input.totalMinor <= 0) {
    return { ok: false, error: 'A payable amount greater than zero is required to generate the dynamic QR code.' };
  }
  const decimals = input.decimals ?? 2;
  const amountMajor = input.totalMinor / Math.pow(10, decimals);
  const amountMajorFixed = amountMajor.toFixed(decimals);
  const deepLink = buildUpiDeepLink({
    vpa: vpaCheck.data,
    payeeName: input.payeeName.trim() || 'BizVoxa',
    amountMajor: amountMajorFixed,
    currency,
    note: input.note,
  });
  return { ok: true, deepLink, amountMajorFixed };
}

export function formatGatewayOptionLabel(displayLabel: string, providerName: string): string {
  const dl = displayLabel.trim();
  const pn = providerName.trim();
  if (!dl) return pn;
  if (!pn || dl.toLowerCase() === pn.toLowerCase() || dl.toLowerCase().includes(pn.toLowerCase())) {
    return dl;
  }
  if (pn.toLowerCase().includes(dl.toLowerCase())) {
    return pn;
  }
  return `${dl} (${pn})`;
}
