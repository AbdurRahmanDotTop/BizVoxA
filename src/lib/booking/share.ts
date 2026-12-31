/**
 * Shared Booking Config, Meeting/Appointment Kind & WhatsApp Share Helpers.
 * Zero duplication across `/bookings`, `/book/[slug]`, API routes & WhatsApp bot.
 */

import { z } from 'zod';

export const BookingKindSchema = z.enum(['appointment', 'meeting']);
export type BookingKind = z.infer<typeof BookingKindSchema>;

export const BookingPageConfigSchema = z.object({
  pageTitle: z.string().trim().max(120).default(''),
  pageSubtitle: z.string().trim().max(400).default(''),
  welcomeMessage: z.string().trim().max(500).default(''),
  confirmationMessage: z
    .string()
    .trim()
    .max(500)
    .default('Your slot is reserved. We will send reminders and updates on WhatsApp.'),
  whatsappNumber: z
    .string()
    .trim()
    .max(24)
    .default(''),
  allowAppointments: z.boolean().default(true),
  allowMeetings: z.boolean().default(true),
  defaultKind: z.enum(['all', 'appointment', 'meeting']).default('all'),
});
export type BookingPageConfig = z.infer<typeof BookingPageConfigSchema>;

export const DEFAULT_BOOKING_PAGE_CONFIG: BookingPageConfig = {
  pageTitle: '',
  pageSubtitle: '',
  welcomeMessage: '',
  confirmationMessage: 'Your slot is reserved. We will send reminders and updates on WhatsApp.',
  whatsappNumber: '',
  allowAppointments: true,
  allowMeetings: true,
  defaultKind: 'all',
};

export function parseBookingPageConfig(raw: unknown): BookingPageConfig {
  const parsed = BookingPageConfigSchema.safeParse(raw ?? {});
  return parsed.success ? parsed.data : { ...DEFAULT_BOOKING_PAGE_CONFIG };
}

export function normalizeWaDigits(rawPhone: string | null | undefined): string {
  return String(rawPhone ?? '').replace(/\D/g, '');
}

/** Builds a safe `https://wa.me/...` deep link for booking initiation or confirmation sharing. */
export function buildWhatsAppShareUrl(params: {
  phone?: string | null;
  message: string;
}): string {
  const digits = normalizeWaDigits(params.phone);
  const text = encodeURIComponent(params.message);
  return digits.length >= 8 ? `https://wa.me/${digits}?text=${text}` : `https://wa.me/?text=${text}`;
}

export function buildBookingLinkMessage(params: {
  businessName: string;
  bookingUrl: string;
  kind?: 'all' | 'appointment' | 'meeting';
}): string {
  const kindLabel =
    params.kind === 'meeting'
      ? 'meeting'
      : params.kind === 'appointment'
        ? 'appointment'
        : 'appointment or meeting';
  return `Book your ${kindLabel} with *${params.businessName}* directly here:\n${params.bookingUrl}`;
}

export function buildBookingConfirmationMessage(params: {
  businessName?: string;
  bookingRef: string;
  customerName: string;
  serviceName: string;
  bookingKind?: string;
  startsAtLabel: string;
  status: string;
  amountLabel?: string;
  customNote?: string;
}): string {
  const kindLabel = params.bookingKind === 'meeting' ? 'Meeting' : 'Appointment';
  const lines = [
    `*${kindLabel} ${params.status.toUpperCase()}*${params.businessName ? ` — ${params.businessName}` : ''}`,
    `Ref: ${params.bookingRef}`,
    `Name: ${params.customerName}`,
    `Service: ${params.serviceName}`,
    `When: ${params.startsAtLabel}`,
  ];
  if (params.amountLabel) lines.push(`Amount: ${params.amountLabel}`);
  if (params.customNote) lines.push('', params.customNote);
  return lines.join('\n');
}
