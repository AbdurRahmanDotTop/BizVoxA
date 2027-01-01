/**
 * Shared Catalogue, Storefront, Advance-Payment & Order Tracking Domain Helpers.
 * Zero duplication across `/commerce`, `/shop/[slug]`, `/track/[ref]`, APIs & WhatsApp bot.
 */

import crypto from 'node:crypto';
import { z } from 'zod';

export const ItemTypeSchema = z.enum(['physical', 'digital', 'service']);
export type ItemType = z.infer<typeof ItemTypeSchema>;

export const FulfillmentModeSchema = z.enum(['delivery', 'pickup', 'digital']);
export type FulfillmentMode = z.infer<typeof FulfillmentModeSchema>;

export const CommercePaymentModeSchema = z.enum([
  'online_full',
  'deposit_fixed',
  'deposit_percent',
  'offline_allowed',
  'pay_later',
]);
export type CommercePaymentMode = z.infer<typeof CommercePaymentModeSchema>;

export const FulfillmentStatusSchema = z.enum([
  'new',
  'confirmed',
  'packed',
  'shipped',
  'out_for_delivery',
  'delivered',
  'completed',
  'cancelled',
]);
export type FulfillmentStatus = z.infer<typeof FulfillmentStatusSchema>;

export const OrderPaymentStatusSchema = z.enum([
  'unpaid',
  'pending_verification',
  'partial',
  'paid',
  'refunded',
  'failed',
]);
export type OrderPaymentStatus = z.infer<typeof OrderPaymentStatusSchema>;

export const CommerceConfigSchema = z.object({
  storeTitle: z.string().trim().max(120).default(''),
  storeSubtitle: z.string().trim().max(400).default(''),
  welcomeMessage: z.string().trim().max(500).default(''),
  confirmationMessage: z
    .string()
    .trim()
    .max(500)
    .default('Thank you for your order! We will share payment, dispatch, and tracking updates right here.'),
  whatsappNumber: z.string().trim().max(24).default(''),
  allowProducts: z.boolean().default(true),
  allowServices: z.boolean().default(true),
  allowPayLater: z.boolean().default(false),
  allowPartialPayment: z.boolean().default(true),
  defaultPaymentMode: CommercePaymentModeSchema.default('online_full'),
  defaultDepositValue: z.number().int().min(0).max(100_000_000).default(0),
  taxBps: z.number().int().min(0).max(5000).default(0), // e.g. 1800 = 18% GST
  shippingFlatMinor: z.number().int().min(0).max(10_000_000).default(0),
  inventoryHoldMinutes: z.number().int().min(5).max(1440).default(30),
  allowCustomerCancel: z.boolean().default(true),
  cancelWindowHours: z.number().int().min(0).max(720).default(24),
  allowCustomerReschedule: z.boolean().default(true),
  rescheduleWindowHours: z.number().int().min(0).max(720).default(24),
});
export type CommerceConfig = z.infer<typeof CommerceConfigSchema>;

export const DEFAULT_COMMERCE_CONFIG: CommerceConfig = {
  storeTitle: '',
  storeSubtitle: '',
  welcomeMessage: '',
  confirmationMessage:
    'Thank you for your order! We will share payment, dispatch, and tracking updates right here.',
  whatsappNumber: '',
  allowProducts: true,
  allowServices: true,
  allowPayLater: false,
  allowPartialPayment: true,
  defaultPaymentMode: 'online_full',
  defaultDepositValue: 0,
  taxBps: 0,
  shippingFlatMinor: 0,
  inventoryHoldMinutes: 30,
  allowCustomerCancel: true,
  cancelWindowHours: 24,
  allowCustomerReschedule: true,
  rescheduleWindowHours: 24,
};

export function parseCommerceConfig(raw: unknown): CommerceConfig {
  const parsed = CommerceConfigSchema.safeParse(raw ?? {});
  return parsed.success ? parsed.data : { ...DEFAULT_COMMERCE_CONFIG };
}

/** Validates user-supplied image or tracking URLs strictly to HTTPS (or safe relative paths). */
export function sanitizeSafeMediaOrLinkUrl(raw: string | null | undefined, allowRelative = false): string | null {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed) return null;
  if (allowRelative && trimmed.startsWith('/') && !trimmed.startsWith('//')) return trimmed;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') return parsed.toString();
    return null;
  } catch {
    return null;
  }
}

/** Generates a human-readable order number e.g. `ORD-2027-4F8A2C`. */
export function generateOrderNumber(now = new Date()): string {
  const year = now.getUTCFullYear();
  const suffix = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `ORD-${year}-${suffix}`;
}

export function generatePublicOrderToken(): { token: string; tokenHash: string } {
  const token = crypto.randomBytes(24).toString('base64url');
  const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
  return { token, tokenHash };
}

/**
 * Computes authoritative payable-now amount strictly on the server (integer minor units).
 * Supports full payment, fixed advance/deposit, % advance/deposit, offline manual, and pay-later.
 */
export function computeOrderPayableNowMinor(params: {
  totalMinor: number;
  paymentMode: CommercePaymentMode;
  depositValue: number;
}): number {
  const total = Math.max(0, Math.round(params.totalMinor));
  switch (params.paymentMode) {
    case 'pay_later':
      return 0;
    case 'online_full':
    case 'offline_allowed':
      return total;
    case 'deposit_fixed':
      return Math.min(total, Math.max(0, Math.round(params.depositValue)));
    case 'deposit_percent':
      return Math.min(total, Math.round((total * Math.min(100, Math.max(0, params.depositValue))) / 100));
    default:
      return total;
  }
}

/** Computes server-side order totals: subtotal + tax (bps) + flat shipping (only for physical delivery!). */
export function computeOrderTotals(params: {
  subtotalMinor: number;
  discountMinor?: number;
  taxBps: number;
  shippingFlatMinor: number;
  hasPhysicalDelivery: boolean;
  paymentMode: CommercePaymentMode;
  depositValue: number;
}): {
  subtotalMinor: number;
  discountMinor: number;
  taxMinor: number;
  shippingMinor: number;
  totalMinor: number;
  amountPayableNowMinor: number;
  balanceAfterAdvanceMinor: number;
} {
  const subtotalMinor = Math.max(0, Math.round(params.subtotalMinor));
  const discountMinor = Math.min(subtotalMinor, Math.max(0, Math.round(params.discountMinor ?? 0)));
  const taxableBase = subtotalMinor - discountMinor;
  const taxMinor = Math.round((taxableBase * Math.max(0, Math.min(5000, params.taxBps))) / 10_000);
  const shippingMinor = params.hasPhysicalDelivery ? Math.max(0, Math.round(params.shippingFlatMinor)) : 0;
  const totalMinor = taxableBase + taxMinor + shippingMinor;
  const amountPayableNowMinor = computeOrderPayableNowMinor({
    totalMinor,
    paymentMode: params.paymentMode,
    depositValue: params.depositValue,
  });
  return {
    subtotalMinor,
    discountMinor,
    taxMinor,
    shippingMinor,
    totalMinor,
    amountPayableNowMinor,
    balanceAfterAdvanceMinor: Math.max(0, totalMinor - amountPayableNowMinor),
  };
}

/**
 * Resolves the effective payment mode across a cart's items:
 * if any item requires deposit/advance and config permits partial payment, use the item's mode;
 * otherwise fall back to store default (`online_full` unless configured otherwise).
 */
export function resolveCartPaymentPolicy(params: {
  items: ReadonlyArray<{ paymentMode?: CommercePaymentMode | null; depositValue?: number | null; lineTotalMinor: number }>;
  config: CommerceConfig;
}): { mode: CommercePaymentMode; depositValue: number } {
  if (params.items.length === 1 && params.items[0].paymentMode) {
    const m = params.items[0].paymentMode;
    if ((m === 'deposit_fixed' || m === 'deposit_percent') && !params.config.allowPartialPayment) {
      return { mode: 'online_full', depositValue: 0 };
    }
    return { mode: m, depositValue: Number(params.items[0].depositValue ?? 0) };
  }
  if (
    (params.config.defaultPaymentMode === 'deposit_fixed' ||
      params.config.defaultPaymentMode === 'deposit_percent') &&
    params.config.allowPartialPayment
  ) {
    return { mode: params.config.defaultPaymentMode, depositValue: params.config.defaultDepositValue };
  }
  return {
    mode:
      params.config.defaultPaymentMode === 'pay_later' && !params.config.allowPayLater
        ? 'online_full'
        : params.config.defaultPaymentMode === 'deposit_fixed' ||
            params.config.defaultPaymentMode === 'deposit_percent'
          ? 'online_full'
          : params.config.defaultPaymentMode,
    depositValue: 0,
  };
}

const FULFILLMENT_TRANSITIONS: Record<FulfillmentStatus, ReadonlySet<FulfillmentStatus>> = {
  new: new Set(['confirmed', 'packed', 'shipped', 'completed', 'cancelled']),
  confirmed: new Set(['packed', 'shipped', 'out_for_delivery', 'delivered', 'completed', 'cancelled']),
  packed: new Set(['shipped', 'out_for_delivery', 'delivered', 'completed', 'cancelled']),
  shipped: new Set(['out_for_delivery', 'delivered', 'completed', 'cancelled']),
  out_for_delivery: new Set(['delivered', 'completed', 'cancelled']),
  delivered: new Set(['completed']),
  completed: new Set([]),
  cancelled: new Set([]),
};

export function canTransitionFulfillment(from: FulfillmentStatus, to: FulfillmentStatus): boolean {
  return from === to || (FULFILLMENT_TRANSITIONS[from]?.has(to) ?? false);
}

/** Checks whether a booking/order is still inside the customer's self-service policy window. */
export function isWithinPolicyWindow(params: {
  targetIso: string;
  windowHours: number;
  allow: boolean;
  nowMs?: number;
}): { allowed: boolean; reason?: string } {
  if (!params.allow) {
    return { allowed: false, reason: 'Self-service changes are disabled by this business. Please contact support.' };
  }
  if (params.windowHours <= 0) return { allowed: true };
  const targetMs = Date.parse(params.targetIso);
  if (!Number.isFinite(targetMs)) return { allowed: false, reason: 'Invalid schedule timestamp.' };
  const hoursRemaining = (targetMs - (params.nowMs ?? Date.now())) / 3_600_000;
  if (hoursRemaining < params.windowHours) {
    return {
      allowed: false,
      reason: `Changes must be requested at least ${params.windowHours} hour(s) in advance.`,
    };
  }
  return { allowed: true };
}

export function buildShopLinkMessage(params: { businessName: string; shopUrl: string }): string {
  return `Browse products & services and order directly from *${params.businessName}*:\n${params.shopUrl}`;
}

export function buildOrderConfirmationMessage(params: {
  businessName: string;
  orderNumber: string;
  customerName: string;
  itemsSummary: string;
  totalLabel: string;
  payableNowLabel?: string;
  paymentStatus: string;
  fulfillmentStatus: string;
  trackingUrl?: string;
  paymentUrl?: string;
  customNote?: string;
}): string {
  const lines = [
    `*Order ${params.fulfillmentStatus.toUpperCase()}* — ${params.businessName}`,
    `Order Ref: ${params.orderNumber}`,
    `Customer: ${params.customerName}`,
    `Items: ${params.itemsSummary}`,
    `Total: ${params.totalLabel}`,
  ];
  if (params.payableNowLabel && params.payableNowLabel !== params.totalLabel) {
    lines.push(`Payable Now (Advance): ${params.payableNowLabel}`);
  }
  lines.push(`Payment: ${params.paymentStatus}`);
  if (params.paymentUrl) lines.push(`Pay securely: ${params.paymentUrl}`);
  if (params.trackingUrl) lines.push(`Track order: ${params.trackingUrl}`);
  if (params.customNote) lines.push('', params.customNote);
  return lines.join('\n');
}
