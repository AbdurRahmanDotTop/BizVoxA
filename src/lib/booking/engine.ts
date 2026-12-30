/**
 * Native Booking Engine Core Domain Logic (PRD-02 §6.11, §13.5; PRD-P7).
 * - 14-state server-validated machine
 * - IANA timezone-safe slot formatting
 * - Authoritative server-side price/deposit calculation (integer minor units)
 * - Public token hashing & hold expiry checks
 */

import crypto from 'node:crypto';

export type BookingStatus =
  | 'draft'
  | 'hold'
  | 'pending_payment'
  | 'confirmed'
  | 'checked_in'
  | 'completed'
  | 'expired'
  | 'cancelled'
  | 'rescheduled'
  | 'no_show'
  | 'payment_failed'
  | 'refund_pending'
  | 'refunded';

const TRANSITIONS: Record<BookingStatus, ReadonlySet<BookingStatus>> = {
  draft: new Set(['hold', 'cancelled']),
  hold: new Set(['pending_payment', 'confirmed', 'expired', 'cancelled']),
  pending_payment: new Set(['confirmed', 'payment_failed', 'expired', 'cancelled']),
  confirmed: new Set(['checked_in', 'completed', 'cancelled', 'rescheduled', 'no_show', 'refund_pending']),
  checked_in: new Set(['completed', 'refund_pending']),
  completed: new Set(['refund_pending']),
  expired: new Set([]),
  cancelled: new Set(['refund_pending']),
  rescheduled: new Set([]),
  no_show: new Set(['refund_pending']),
  payment_failed: new Set(['pending_payment', 'expired', 'cancelled']),
  refund_pending: new Set(['refunded']),
  refunded: new Set([]),
};

export function canTransitionBooking(from: BookingStatus, to: BookingStatus): boolean {
  return from === to || TRANSITIONS[from].has(to);
}

export function assertBookingTransition(from: BookingStatus, to: BookingStatus): void {
  if (!canTransitionBooking(from, to)) {
    throw new Error(`Invalid booking state transition: ${from} -> ${to}`);
  }
}

export function isHoldActive(holdExpiresAtIso: string | null, nowMs = Date.now()): boolean {
  if (!holdExpiresAtIso) return false;
  return Date.parse(holdExpiresAtIso) > nowMs;
}

/** Computes authoritative payable amount strictly on the server in integer minor units. */
export function computeBookingPayableMinor(params: {
  serviceUnitPriceMinor: number;
  quantity: number;
  paymentMode: 'none' | 'online_full' | 'deposit_fixed' | 'deposit_percent' | 'offline_allowed' | 'pay_later';
  depositValue: number;
}): number {
  const total = Math.max(0, Math.round(params.serviceUnitPriceMinor)) * Math.max(1, Math.round(params.quantity));
  switch (params.paymentMode) {
    case 'none':
    case 'pay_later':
      return 0;
    case 'online_full':
    case 'offline_allowed':
      return total;
    case 'deposit_fixed':
      return Math.min(total, Math.max(0, Math.round(params.depositValue)));
    case 'deposit_percent':
      return Math.min(total, Math.round((total * Math.min(100, Math.max(0, params.depositValue))) / 100));
    default: {
      const exhaustive: never = params.paymentMode;
      throw new Error(`Unsupported booking payment mode: ${String(exhaustive)}`);
    }
  }
}

export function generatePublicBookingToken(): { token: string; tokenHash: string } {
  const token = crypto.randomBytes(24).toString('base64url');
  const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
  return { token, tokenHash };
}

export function formatSlotInTimezone(isoUtc: string, timeZone: string, locale = 'en-IN'): string {
  return new Intl.DateTimeFormat(locale, {
    timeZone,
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date(isoUtc));
}

export function rangesOverlap(aStartMs: number, aEndMs: number, bStartMs: number, bEndMs: number): boolean {
  return aStartMs < bEndMs && bStartMs < aEndMs;
}
