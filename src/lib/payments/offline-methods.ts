/**
 * Direct Bank Transfer & Cash Payment Method Schemas & Rules.
 *
 * Security & Compliance:
 * - Neither method auto-marks any payment as PAID from customer screenshots or text.
 * - Payments stay strictly in `offline_awaiting_verification` until an authorized
 *   human finance/admin operator verifies actual bank/cash receipt.
 * - Account numbers are masked for display (last 4 digits only).
 */

import { z } from 'zod';

export const BankTransferPublicConfigSchema = z.object({
  bankName: z.string().trim().min(2).max(120),
  accountHolder: z.string().trim().min(2).max(160),
  accountNumber: z.string().trim().min(4).max(40).optional(),
  accountLast4: z.string().regex(/^\d{4}$/, 'Provide last 4 digits only for masked summary').optional(),
  ifscOrSwift: z.string().trim().min(4).max(20),
  branchName: z.string().trim().max(160).optional(),
  upiId: z.string().trim().max(100).optional(),
  instructions: z.string().trim().max(600).default('Share UTR/reference number after transfer for staff verification.'),
  dualApprovalThresholdMinor: z.number().int().nonnegative().nullable().default(null),
});

export const CashPublicConfigSchema = z.object({
  branchLabel: z.string().trim().min(2).max(120).default('Main Desk / Branch'),
  instructions: z.string().trim().max(600).default('Pay directly at the venue counter. Collect a signed receipt.'),
  maxCashAmountMinor: z.number().int().nonnegative().nullable().default(null),
  dualApprovalThresholdMinor: z.number().int().nonnegative().nullable().default(null),
});

export function maskAccountNumber(raw: string): string {
  const digits = raw.replace(/\s+/g, '');
  if (digits.length <= 4) return '••••';
  return `${'•'.repeat(Math.min(8, digits.length - 4))}${digits.slice(-4)}`;
}
