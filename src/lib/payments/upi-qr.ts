/**
 * Manual UPI / QR Code / VPA Payment Validation & Safe Image Magic-Byte Checks.
 *
 * Security Rules:
 * - Zero auto-approval from customer screenshots or UTR text!
 * - Only PNG, JPEG, and WebP images accepted (SVG strictly blocked to prevent stored XSS).
 */

import { z } from 'zod';

export const UpiVpaSchema = z
  .string()
  .trim()
  .min(5)
  .max(120)
  .regex(/^[a-zA-Z0-9._-]{2,256}@[a-zA-Z]{2,64}$/, 'Enter a valid UPI ID / VPA (e.g. bizvoxa@upi)');

export const UpiPublicConfigSchema = z.object({
  vpa: UpiVpaSchema,
  payeeName: z.string().trim().min(2).max(120),
  qrStoragePath: z.string().trim().max(400).optional(),
  instructions: z
    .string()
    .trim()
    .max(500)
    .default('Scan QR or pay to UPI ID, then submit your 12-digit UTR & payment screenshot for verification.'),
});

export function buildUpiDeepLink(params: {
  vpa: string;
  payeeName: string;
  amountMajor?: string | number;
  currency?: string;
  note?: string;
}): string {
  const qs = new URLSearchParams({
    pa: params.vpa.trim(),
    pn: params.payeeName.trim().slice(0, 60),
    cu: (params.currency ?? 'INR').toUpperCase(),
  });
  if (params.amountMajor !== undefined && Number(params.amountMajor) > 0) {
    qs.set('am', Number(params.amountMajor).toFixed(2));
  }
  if (params.note) {
    qs.set('tn', params.note.trim().slice(0, 60));
  }
  return `upi://pay?${qs.toString()}`;
}

export type SafeImageType = 'png' | 'jpeg' | 'webp';

/** Detects actual image format from file magic bytes (never trusts MIME header or filename alone!). */
export function detectSafeImageFormat(bytes: Uint8Array): SafeImageType | null {
  if (bytes.length < 12) return null;
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    return 'png';
  }
  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'jpeg';
  }
  // WebP: RIFF....WEBP
  if (
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return 'webp';
  }
  return null;
}

export const IMAGE_MIME_BY_FORMAT: Record<SafeImageType, string> = {
  png: 'image/png',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
};
