/**
 * BizVoxa Booking Lifecycle Notifications (Email + Official WhatsApp Cloud API).
 *
 * Reuses `BrevoEmailAdapter` + `renderBizVoxaEmailHtml` + `escapeEmailHtml` from
 * `src/lib/email/adapter.ts` and AES-256-GCM `decrypt()` from `src/lib/whatsapp/encryption.ts`.
 * Never throws on unconfigured providers — records honest delivery status in `booking_events`.
 */

import {
  BrevoEmailAdapter,
  escapeEmailHtml,
  renderBizVoxaEmailHtml,
} from '@/lib/email/adapter';
import { createServiceClient } from '@/lib/supabase/service';
import { decrypt } from '@/lib/whatsapp/encryption';

const META_GRAPH_VERSION = process.env.META_GRAPH_API_VERSION ?? 'v21.0';

export type BookingNotificationEvent = 'created' | 'confirmed' | 'completed' | 'rescheduled' | 'cancelled';

export interface BookingNotificationPayload {
  tenantId: string;
  bookingId: string;
  businessName: string;
  event: BookingNotificationEvent;
  bookingRef: string;
  bookingKind: string;
  meetingType?: string;
  serviceName: string;
  customerName: string;
  customerPhoneE164: string;
  customerEmail?: string | null;
  startsAtIso: string;
  endsAtIso: string;
  timeZone?: string;
  resourceName?: string | null;
  staffName?: string | null;
  status: string;
  amountLabel: string;
  customNote?: string;
  skipWhatsApp?: boolean;
}

export interface BookingNotificationResult {
  email: 'sent' | 'dry_run' | 'skipped_no_email' | 'failed';
  whatsapp: 'sent' | 'skipped_not_connected' | 'skipped' | 'failed';
}

function formatSlotWindow(startsAtIso: string, endsAtIso: string, timeZone: string): { dateLabel: string; timeLabel: string } {
  const start = new Date(startsAtIso);
  const end = new Date(endsAtIso);
  const dateLabel = new Intl.DateTimeFormat('en-IN', {
    dateStyle: 'full',
    timeZone,
  }).format(start);
  const startTime = new Intl.DateTimeFormat('en-IN', { timeStyle: 'short', timeZone }).format(start);
  const endTime = new Intl.DateTimeFormat('en-IN', { timeStyle: 'short', timeZone }).format(end);
  return { dateLabel, timeLabel: `${startTime} – ${endTime} (${timeZone})` };
}

function eventCopy(event: BookingNotificationEvent, kindLabel: string): {
  subjectPrefix: string;
  heading: string;
  badgeText: string;
  badgeTone: 'teal' | 'amber' | 'red' | 'blue';
  waTitle: string;
} {
  switch (event) {
    case 'confirmed':
      return {
        subjectPrefix: `${kindLabel} Confirmed`,
        heading: `Your ${kindLabel.toLowerCase()} is confirmed`,
        badgeText: 'Confirmed',
        badgeTone: 'teal',
        waTitle: `${kindLabel} Confirmed`,
      };
    case 'completed':
      return {
        subjectPrefix: `${kindLabel} Completed`,
        heading: `Your ${kindLabel.toLowerCase()} is completed`,
        badgeText: 'Completed',
        badgeTone: 'teal',
        waTitle: `${kindLabel} Completed — Thank you!`,
      };
    case 'rescheduled':
      return {
        subjectPrefix: `${kindLabel} Rescheduled`,
        heading: `Your ${kindLabel.toLowerCase()} has been rescheduled`,
        badgeText: 'Rescheduled',
        badgeTone: 'blue',
        waTitle: `${kindLabel} Rescheduled`,
      };
    case 'cancelled':
      return {
        subjectPrefix: `${kindLabel} Cancelled`,
        heading: `Your ${kindLabel.toLowerCase()} was cancelled`,
        badgeText: 'Cancelled',
        badgeTone: 'red',
        waTitle: `${kindLabel} Cancelled`,
      };
    default:
      return {
        subjectPrefix: `${kindLabel} Received`,
        heading: `Your ${kindLabel.toLowerCase()} details`,
        badgeText: 'Slot Reserved',
        badgeTone: 'amber',
        waTitle: `${kindLabel} Received`,
      };
  }
}

export async function sendBookingNotifications(input: BookingNotificationPayload): Promise<BookingNotificationResult> {
  const tz = input.timeZone || 'Asia/Kolkata';
  const kindLabel = input.bookingKind === 'meeting' ? 'Meeting' : 'Appointment';
  const copy = eventCopy(input.event, kindLabel);
  const { dateLabel, timeLabel } = formatSlotWindow(input.startsAtIso, input.endsAtIso, tz);
  const resourceOrStaff = [
    input.resourceName ? `Seat/Room: ${input.resourceName}` : null,
    input.staffName ? `Staff: ${input.staffName}` : null,
  ]
    .filter(Boolean)
    .join(' · ') || 'Auto-assigned';

  const result: BookingNotificationResult = {
    email: input.customerEmail ? 'failed' : 'skipped_no_email',
    whatsapp: input.skipWhatsApp ? 'skipped' : 'skipped_not_connected',
  };

  // 1. BizVoxa-branded Email via Brevo adapter
  if (input.customerEmail && input.customerEmail.includes('@')) {
    try {
      const rows: Array<[string, string]> = [
        ['Reference ID', input.bookingRef],
        ['Booking Type', kindLabel],
        ['Service', input.serviceName],
        ['Date', dateLabel],
        ['Time Slot', timeLabel],
        ['Mode', (input.meetingType ?? 'in_person').replace('_', ' ')],
        ['Seat / Room / Staff', resourceOrStaff],
        ['Status', input.status.toUpperCase()],
        ['Amount', input.amountLabel],
      ];
      const tableHtml = `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="margin:18px 0 8px 0;background:#F7F9FC;border:1px solid #E4E9F0;border-radius:10px;">
        ${rows
          .map(
            ([k, v], i) => `<tr>
              <td style="padding:9px 14px;font-size:13px;color:#667085;${i > 0 ? 'border-top:1px solid #E4E9F0;' : ''}width:40%;">${escapeEmailHtml(k)}</td>
              <td style="padding:9px 14px;font-size:13px;font-weight:700;color:#101828;${i > 0 ? 'border-top:1px solid #E4E9F0;' : ''}text-align:right;">${escapeEmailHtml(v)}</td>
            </tr>`
          )
          .join('')}
      </table>`;

      const html = renderBizVoxaEmailHtml({
        brandName: input.businessName,
        preheader: `${copy.subjectPrefix} with ${input.businessName} on ${dateLabel} (${timeLabel}).`,
        badgeText: copy.badgeText,
        badgeTone: copy.badgeTone,
        heading: copy.heading,
        bodyHtml: `<p style="margin:0 0 12px 0;">Hello ${escapeEmailHtml(input.customerName)},</p>
          <p style="margin:0 0 12px 0;">Here are your complete booking details with <strong>${escapeEmailHtml(input.businessName)}</strong>:</p>
          ${tableHtml}
          ${input.customNote ? `<p style="margin:12px 0 0 0;font-size:13px;color:#475467;">${escapeEmailHtml(input.customNote)}</p>` : ''}`,
      });
      const text = [
        `${copy.subjectPrefix} — ${input.businessName}`,
        `Hello ${input.customerName},`,
        '',
        ...rows.map(([k, v]) => `${k}: ${v}`),
        ...(input.customNote ? ['', input.customNote] : []),
      ].join('\n');

      const adapter = new BrevoEmailAdapter(process.env.BREVO_API_KEY);
      const sent = await adapter.sendEmail({
        to: [{ email: input.customerEmail, name: input.customerName }],
        subject: `${copy.subjectPrefix} – ${input.serviceName} (${input.businessName})`,
        html,
        text,
        tags: ['bizvoxa', 'booking', input.event],
      });
      result.email = sent.dryRun ? 'dry_run' : 'sent';
    } catch {
      result.email = 'failed';
    }
  }

  // 2. Official Meta WhatsApp Cloud API notification (if tenant has connected WABA credentials)
  if (!input.skipWhatsApp) {
    try {
      const admin = createServiceClient();
      const { data: conn } = await admin
        .from('wa_connections')
        .select('id, phone_number_id')
        .eq('tenant_id', input.tenantId)
        .eq('status', 'connected')
        .limit(1)
        .maybeSingle();

      if (conn?.id && conn.phone_number_id) {
        const { data: cred } = await admin
          .from('wa_credentials')
          .select('access_token_enc')
          .eq('connection_id', conn.id)
          .eq('tenant_id', input.tenantId)
          .maybeSingle();

        if (cred?.access_token_enc) {
          const accessToken = decrypt(cred.access_token_enc);
          const waText = [
            `*${copy.waTitle}* — ${input.businessName}`,
            `Ref: ${input.bookingRef}`,
            `Type: ${kindLabel}`,
            `Service: ${input.serviceName}`,
            `Date: ${dateLabel}`,
            `Time: ${timeLabel}`,
            `Assigned: ${resourceOrStaff}`,
            `Status: ${input.status.toUpperCase()}`,
            `Amount: ${input.amountLabel}`,
            ...(input.customNote ? ['', input.customNote] : []),
          ].join('\n');

          const waRes = await fetch(`https://graph.facebook.com/${META_GRAPH_VERSION}/${conn.phone_number_id}/messages`, {
            method: 'POST',
            headers: {
              authorization: `Bearer ${accessToken}`,
              'content-type': 'application/json',
            },
            body: JSON.stringify({
              messaging_product: 'whatsapp',
              recipient_type: 'individual',
              to: input.customerPhoneE164.replace(/^\+/, ''),
              type: 'text',
              text: { body: waText },
            }),
            signal: AbortSignal.timeout(8_000),
          });
          result.whatsapp = waRes.ok ? 'sent' : 'failed';
        }
      }
    } catch {
      result.whatsapp = 'failed';
    }
  }

  // 3. Log notification attempt cleanly to booking_events (no PII leak)
  try {
    const admin = createServiceClient();
    await admin.from('booking_events').insert({
      booking_id: input.bookingId,
      tenant_id: input.tenantId,
      event_type: `notification_${input.event}`,
      to_status: input.status,
      metadata: {
        email_status: result.email,
        whatsapp_status: result.whatsapp,
      },
    });
  } catch {
    // Non-fatal
  }

  return result;
}
