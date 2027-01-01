/**
 * BizVoxa Commerce / Order Lifecycle Notifications (Branded Email + Official Meta WhatsApp Cloud API).
 * Reuses `BrevoEmailAdapter`, `renderBizVoxaEmailHtml`, `escapeEmailHtml`, and AES-256-GCM `decrypt()`.
 * Never throws on unconfigured providers — logs honest delivery outcomes in `order_events`.
 */

import {
  BrevoEmailAdapter,
  escapeEmailHtml,
  renderBizVoxaEmailHtml,
} from '@/lib/email/adapter';
import { createServiceClient } from '@/lib/supabase/service';
import { decrypt } from '@/lib/whatsapp/encryption';
import { buildOrderConfirmationMessage } from './store-config';

const META_GRAPH_VERSION = process.env.META_GRAPH_API_VERSION ?? 'v21.0';

export type OrderNotificationEvent =
  | 'created'
  | 'payment_received'
  | 'partial_payment'
  | 'status_updated'
  | 'cancelled'
  | 'refunded';

export interface OrderNotificationInput {
  tenantId: string;
  orderId: string;
  businessName: string;
  event: OrderNotificationEvent;
  orderNumber: string;
  customerName: string;
  customerPhoneE164?: string | null;
  customerEmail?: string | null;
  itemsSummary: string;
  totalLabel: string;
  paidLabel?: string;
  balanceLabel?: string;
  paymentStatus: string;
  fulfillmentStatus: string;
  trackingUrl?: string;
  trackingCode?: string | null;
  receiptUrl?: string;
  paymentUrl?: string;
  customNote?: string;
}

export interface OrderNotificationResult {
  email: 'sent' | 'dry_run' | 'skipped_no_email' | 'failed';
  whatsapp: 'sent' | 'skipped_not_connected' | 'skipped_no_phone' | 'failed';
}

function eventMeta(event: OrderNotificationEvent) {
  switch (event) {
    case 'payment_received':
      return { subject: 'Payment Received & Order Confirmed', heading: 'Payment verified!', badge: 'Paid', tone: 'teal' as const };
    case 'partial_payment':
      return { subject: 'Advance Payment Received', heading: 'Advance payment verified', badge: 'Advance Paid', tone: 'blue' as const };
    case 'status_updated':
      return { subject: 'Order Update', heading: 'Your order status updated', badge: 'Updated', tone: 'blue' as const };
    case 'cancelled':
      return { subject: 'Order Cancelled', heading: 'Your order was cancelled', badge: 'Cancelled', tone: 'red' as const };
    case 'refunded':
      return { subject: 'Order Refund Update', heading: 'Refund update for your order', badge: 'Refunded', tone: 'amber' as const };
    default:
      return { subject: 'Order Placed', heading: 'Thanks for your order!', badge: 'Order Received', tone: 'teal' as const };
  }
}

export async function sendOrderNotifications(input: OrderNotificationInput): Promise<OrderNotificationResult> {
  const result: OrderNotificationResult = {
    email: input.customerEmail ? 'failed' : 'skipped_no_email',
    whatsapp: input.customerPhoneE164 ? 'skipped_not_connected' : 'skipped_no_phone',
  };
  const meta = eventMeta(input.event);

  // 1. Branded Email via Brevo
  if (input.customerEmail) {
    try {
      const rows = [
        ['Order Reference', input.orderNumber],
        ['Items', input.itemsSummary],
        ['Total', input.totalLabel],
        ...(input.paidLabel ? [['Amount Paid', input.paidLabel]] : []),
        ...(input.balanceLabel ? [['Balance Remaining', input.balanceLabel]] : []),
        ['Payment Status', input.paymentStatus],
        ['Fulfillment Status', input.fulfillmentStatus],
        ...(input.trackingCode ? [['Tracking Code', input.trackingCode]] : []),
      ];
      const detailsHtml = `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border:1px solid #E4E9F0;border-radius:10px;overflow:hidden;margin:12px 0;">${rows
        .map(
          ([k, v]) =>
            `<tr><td style="padding:8px 12px;background:#F7F9FC;border-bottom:1px solid #E4E9F0;font-size:12px;color:#475467;width:40%;">${escapeEmailHtml(k)}</td><td style="padding:8px 12px;border-bottom:1px solid #E4E9F0;font-size:13px;font-weight:600;color:#101828;">${escapeEmailHtml(v)}</td></tr>`
        )
        .join('')}</table>`;

      const ctaUrl = input.paymentUrl || input.receiptUrl || input.trackingUrl;
      const ctaLabel = input.paymentUrl
        ? 'Complete Payment'
        : input.receiptUrl
          ? 'Download Receipt PDF'
          : 'Track Your Order';

      const bodyHtml = [
        `<p style="margin:0 0 12px;">Hi <strong>${escapeEmailHtml(input.customerName)}</strong>,</p>`,
        `<p style="margin:0 0 12px;">Here is the latest update on your order with <strong>${escapeEmailHtml(input.businessName)}</strong>.</p>`,
        detailsHtml,
        input.customNote ? `<p style="margin:12px 0 0;color:#475467;font-size:13px;">${escapeEmailHtml(input.customNote)}</p>` : '',
        input.receiptUrl && input.trackingUrl
          ? `<p style="margin:12px 0 0;font-size:13px;"><a href="${escapeEmailHtml(input.trackingUrl)}" style="color:#006B5C;font-weight:600;">Track Order Online</a></p>`
          : '',
      ].join('');

      const html = renderBizVoxaEmailHtml({
        preheader: `${meta.subject} · ${input.orderNumber}`,
        heading: meta.heading,
        badgeText: meta.badge,
        badgeTone: meta.tone,
        bodyHtml,
        ctaLabel: ctaUrl ? ctaLabel : undefined,
        ctaUrl: ctaUrl || undefined,
        footerNote: `${input.businessName} · Order Notification`,
      });

      const text = buildOrderConfirmationMessage({
        businessName: input.businessName,
        orderNumber: input.orderNumber,
        customerName: input.customerName,
        itemsSummary: input.itemsSummary,
        totalLabel: input.totalLabel,
        payableNowLabel: input.paidLabel,
        paymentStatus: input.paymentStatus,
        fulfillmentStatus: input.fulfillmentStatus,
        trackingUrl: input.trackingUrl,
        paymentUrl: input.paymentUrl,
        customNote: input.customNote,
      });

      const adapter = new BrevoEmailAdapter(process.env.BREVO_API_KEY);
      const sent = await adapter.sendEmail({
        to: [{ email: input.customerEmail, name: input.customerName }],
        subject: `${meta.subject} – ${input.orderNumber} (${input.businessName})`,
        html,
        text,
        tags: ['bizvoxa', 'commerce', input.event],
      });
      result.email = sent.dryRun ? 'dry_run' : 'sent';
    } catch {
      result.email = 'failed';
    }
  }

  // 2. Official Meta WhatsApp Cloud API notification
  if (input.customerPhoneE164) {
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
          const waLines = [
            buildOrderConfirmationMessage({
              businessName: input.businessName,
              orderNumber: input.orderNumber,
              customerName: input.customerName,
              itemsSummary: input.itemsSummary,
              totalLabel: input.totalLabel,
              payableNowLabel: input.paidLabel,
              paymentStatus: input.paymentStatus,
              fulfillmentStatus: input.fulfillmentStatus,
              trackingUrl: input.trackingUrl,
              paymentUrl: input.paymentUrl,
              customNote: input.customNote,
            }),
          ];
          if (input.receiptUrl) waLines.push(`Receipt PDF: ${input.receiptUrl}`);
          if (input.trackingCode) waLines.push(`Tracking Code: ${input.trackingCode}`);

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
              text: { body: waLines.join('\n') },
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

  // 3. Log cleanly to order_events
  try {
    const admin = createServiceClient();
    await admin.from('order_events').insert({
      order_id: input.orderId,
      tenant_id: input.tenantId,
      event_type: `notification.${input.event}`,
      to_status: input.fulfillmentStatus,
      note: `Email: ${result.email} · WhatsApp: ${result.whatsapp}`,
      metadata: { email: result.email, whatsapp: result.whatsapp },
    });
  } catch {
    // Non-fatal
  }

  return result;
}
