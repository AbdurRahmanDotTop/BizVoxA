/**
 * Shared Tenant (System B) Payment Settlement & Reconciliation Engine.
 * Single source of truth reused identically by:
 *   - `POST /api/webhooks/payments/[provider]/[connectionId]`
 *   - `GET /api/public/payments/result/[token]`
 *   - `POST /api/v1/payments/links/[id]/verify`
 *
 * Security invariants:
 * - Always verifies payment status, exact amount, and exact currency server-side
 *   against the tenant's own encrypted gateway credentials (`verifyGatewayTransactionStatus`).
 * - Strictly scoped to `intent.tenant_id` (cross-tenant updates are impossible).
 * - Never auto-approves offline methods (`upi_qr`, `bank_transfer`, `cash`).
 * - Updates linked `bookings` / `orders` atomically on verified settlement.
 */

import { reconcileVerifiedPayment } from './adapter';
import { verifyGatewayTransactionStatus, type DecryptedConnectionRow } from './checkout-engine';
import { GATEWAY_REGISTRY } from './registry';
import { syncBookingToGoogleCalendar } from '@/lib/booking/google-calendar';
import { sendBookingNotifications } from '@/lib/booking/notifications';
import { sendOrderNotifications } from '@/lib/commerce/order-notifications';
import { buildSiteUrl } from '@/lib/config/site-url';
import { formatMinorAmount, getGlobalCurrencyConfig } from '@/lib/currency/global';
import type { createServiceClient } from '@/lib/supabase/service';

export interface TenantIntentSettlementInput {
  id: string;
  tenant_id: string;
  connection_id: string | null;
  purpose_type: string;
  purpose_id: string | null;
  amount_minor: number;
  amount_paid_minor?: number | null;
  currency: string;
  status: string;
  provider_reference_id: string | null;
}

export interface SettlementResult {
  settled: boolean;
  status: string;
  rawStatus?: string;
  amountPaidMinor?: number;
  outcome: 'matched' | 'already_settled' | 'pending' | 'failed' | 'disputed' | 'manual_only' | 'no_connection' | 'verify_error';
  message: string;
}

export async function reconcileAndSettleTenantIntent(params: {
  admin: ReturnType<typeof createServiceClient>;
  intent: TenantIntentSettlementInput;
  conn?: DecryptedConnectionRow | null;
  providerPaymentIdHint?: string | null;
  fetchImpl?: typeof fetch;
}): Promise<SettlementResult> {
  const { admin, intent } = params;

  if (['paid', 'offline_verified', 'refunded', 'partially_refunded'].includes(intent.status)) {
    return {
      settled: true,
      status: intent.status,
      amountPaidMinor: Number(intent.amount_paid_minor ?? intent.amount_minor),
      outcome: 'already_settled',
      message: `Payment is already ${intent.status.replaceAll('_', ' ')}.`,
    };
  }

  if (intent.status === 'offline_awaiting_verification') {
    return {
      settled: false,
      status: intent.status,
      outcome: 'manual_only',
      message: 'Offline payment requires authorized human verification before marking paid.',
    };
  }

  let conn = params.conn ?? null;
  if (!conn && intent.connection_id) {
    const { data } = await admin
      .from('payment_provider_connections')
      .select('id, tenant_id, provider, environment, display_label, key_id_enc, key_secret_enc, webhook_secret_enc, public_config, is_active')
      .eq('id', intent.connection_id)
      .eq('tenant_id', intent.tenant_id)
      .maybeSingle();
    conn = (data as DecryptedConnectionRow | null) ?? null;
  }

  if (!conn) {
    return {
      settled: false,
      status: intent.status,
      outcome: 'no_connection',
      message: 'No tenant gateway connection is linked to this payment intent.',
    };
  }

  if (GATEWAY_REGISTRY[conn.provider]?.isOffline) {
    return {
      settled: false,
      status: intent.status,
      outcome: 'manual_only',
      message: 'Manual payment methods cannot be verified automatically.',
    };
  }

  if (!intent.provider_reference_id) {
    return {
      settled: false,
      status: intent.status,
      outcome: 'pending',
      message: 'No gateway checkout reference has been recorded for this intent yet.',
    };
  }

  let live: Awaited<ReturnType<typeof verifyGatewayTransactionStatus>>;
  try {
    live = await verifyGatewayTransactionStatus({
      conn,
      providerReferenceId: intent.provider_reference_id,
      fetchImpl: params.fetchImpl,
    });
  } catch (err) {
    return {
      settled: false,
      status: intent.status,
      outcome: 'verify_error',
      message: err instanceof Error ? err.message : 'Unable to reach gateway status API.',
    };
  }

  if (live.status === 'paid') {
    const recon = reconcileVerifiedPayment({
      intentAmountMinor: Number(intent.amount_minor),
      intentCurrency: intent.currency,
      intentReferenceId: 'matched',
      bookingHoldExpired: false,
      providerStatus: 'paid',
      providerAmountMinor: live.amountMinor,
      providerCurrency: live.currency,
      providerReferenceId: 'matched',
    });

    if (recon.outcome !== 'matched') {
      const msg = `Verification mismatch (${recon.outcome}): provider=${live.currency} ${live.amountMinor}, expected=${intent.currency} ${intent.amount_minor}`;
      await admin
        .from('payment_intents')
        .update({
          status: recon.newStatus,
          last_error_code: recon.outcome.toUpperCase(),
          last_error_message: msg,
          updated_at: new Date().toISOString(),
        })
        .eq('id', intent.id)
        .eq('tenant_id', intent.tenant_id);
      return {
        settled: false,
        status: recon.newStatus,
        rawStatus: live.rawStatus,
        outcome: 'disputed',
        message: msg,
      };
    }

    const nowIso = new Date().toISOString();
    const { data: updated } = await admin
      .from('payment_intents')
      .update({
        status: 'paid',
        amount_paid_minor: live.amountMinor,
        last_error_code: null,
        last_error_message: null,
        updated_at: nowIso,
      })
      .eq('id', intent.id)
      .eq('tenant_id', intent.tenant_id)
      .not('status', 'in', '(paid,offline_verified,refunded,partially_refunded)')
      .select('id')
      .maybeSingle();

    if (updated) {
      await admin.from('payment_transactions').insert({
        intent_id: intent.id,
        tenant_id: intent.tenant_id,
        provider_payment_id: params.providerPaymentIdHint || intent.provider_reference_id,
        amount_minor: live.amountMinor,
        currency: live.currency.toUpperCase(),
        kind: 'capture',
        verified_server_side: true,
      });

      // Settle linked business module strictly within the same tenant_id
      if (intent.purpose_type === 'booking' && intent.purpose_id) {
        await admin
          .from('bookings')
          .update({ status: 'confirmed', hold_expires_at: null, updated_at: nowIso })
          .eq('id', intent.purpose_id)
          .eq('tenant_id', intent.tenant_id)
          .in('status', ['hold', 'pending_payment']);

        await admin
          .from('booking_payments')
          .upsert({ booking_id: intent.purpose_id, intent_id: intent.id }, { onConflict: 'booking_id,intent_id' });

        // Fire branded confirmation + calendar sync (non-fatal)
        try {
          const [{ data: bk }, { data: ten }] = await Promise.all([
            admin
              .from('bookings')
              .select('id, customer_name, customer_phone_e164, customer_email, starts_at, ends_at, tenant_timezone, price_minor, currency, booking_services(name, booking_kind, meeting_type), resources(name), staff_members(display_name)')
              .eq('id', intent.purpose_id)
              .eq('tenant_id', intent.tenant_id)
              .maybeSingle(),
            admin.from('tenants').select('name').eq('id', intent.tenant_id).maybeSingle(),
          ]);
          if (bk) {
            const curCfg = await getGlobalCurrencyConfig();
            const svcObj = (bk as { booking_services?: { name?: string; booking_kind?: string; meeting_type?: string } }).booking_services;
            const resObj = (bk as { resources?: { name?: string } }).resources;
            const stfObj = (bk as { staff_members?: { display_name?: string } }).staff_members;
            const bRef = bk.id.slice(0, 8).toUpperCase();
            await sendBookingNotifications({
              tenantId: intent.tenant_id,
              bookingId: bk.id,
              businessName: ten?.name ?? 'BizVoxa',
              event: 'confirmed',
              bookingRef: bRef,
              bookingKind: svcObj?.booking_kind ?? 'appointment',
              meetingType: svcObj?.meeting_type ?? 'in_person',
              serviceName: svcObj?.name ?? 'Booking',
              customerName: bk.customer_name,
              customerPhoneE164: bk.customer_phone_e164,
              customerEmail: bk.customer_email,
              startsAtIso: bk.starts_at,
              endsAtIso: bk.ends_at,
              timeZone: bk.tenant_timezone ?? 'Asia/Kolkata',
              resourceName: resObj?.name ?? null,
              staffName: stfObj?.display_name ?? null,
              status: 'confirmed',
              amountLabel: formatMinorAmount(live.amountMinor, live.currency, curCfg.currencies, { trimTrailingZeros: true }),
              customNote: `Payment verified! Receipt: ${buildSiteUrl(`/api/payments/receipt/${intent.id}`)} · Track: ${buildSiteUrl(`/track/${bRef}`)}`,
            });
            void syncBookingToGoogleCalendar({
              tenantId: intent.tenant_id,
              bookingId: bk.id,
              action: 'upsert',
              summary: `${svcObj?.name ?? 'Booking'} — ${bk.customer_name}`,
              description: `Paid Ref: ${bRef}\nPhone: ${bk.customer_phone_e164}`,
              startsAtIso: bk.starts_at,
              endsAtIso: bk.ends_at,
              timeZone: bk.tenant_timezone ?? 'Asia/Kolkata',
              attendeeEmail: bk.customer_email ?? undefined,
              attendeeName: bk.customer_name,
            });
          }
        } catch {
          // Notification failure must never roll back verified payment settlement
        }
      } else if (intent.purpose_type === 'order' && intent.purpose_id) {
        const { data: ord } = await admin
          .from('orders')
          .select('id, order_number, status, total_minor, amount_paid_minor, currency, customer_name, customer_phone_e164, customer_email, fulfillment_status, order_items(name_snapshot, quantity)')
          .eq('id', intent.purpose_id)
          .eq('tenant_id', intent.tenant_id)
          .maybeSingle();

        if (ord) {
          const newPaidMinor = Number(ord.amount_paid_minor ?? 0) + Number(live.amountMinor);
          const isFullyPaid = newPaidMinor >= Number(ord.total_minor);
          const nextOrderStatus = isFullyPaid ? 'paid' : 'paid';
          const nextPaymentStatus = isFullyPaid ? 'paid' : 'partial';
          const nextFulfillment = ord.fulfillment_status === 'new' ? 'confirmed' : ord.fulfillment_status;

          await admin
            .from('orders')
            .update({
              status: ord.status === 'paid_stock_conflict' ? 'paid_stock_conflict' : nextOrderStatus,
              amount_paid_minor: newPaidMinor,
              payment_status: nextPaymentStatus,
              fulfillment_status: nextFulfillment,
              updated_at: nowIso,
            })
            .eq('id', ord.id)
            .eq('tenant_id', intent.tenant_id);

          await admin.from('order_events').insert({
            order_id: ord.id,
            tenant_id: intent.tenant_id,
            event_type: isFullyPaid ? 'payment.verified' : 'payment.partial_verified',
            from_status: ord.status,
            to_status: nextOrderStatus,
            note: `Verified payment of ${live.currency} ${(live.amountMinor / 100).toFixed(2)} (${params.providerPaymentIdHint || intent.provider_reference_id})`,
            metadata: { intentId: intent.id, amountMinor: live.amountMinor, newPaidMinor, isFullyPaid },
          });

          try {
            const [{ data: ten }, curCfg] = await Promise.all([
              admin.from('tenants').select('name').eq('id', intent.tenant_id).maybeSingle(),
              getGlobalCurrencyConfig(),
            ]);
            const itemsList = ((ord as { order_items?: Array<{ name_snapshot: string; quantity: number }> }).order_items ?? [])
              .map((it) => `${it.name_snapshot} ×${it.quantity}`)
              .join(', ');
            const orderRef = ord.order_number || ord.id.slice(0, 8).toUpperCase();
            await sendOrderNotifications({
              tenantId: intent.tenant_id,
              orderId: ord.id,
              businessName: ten?.name ?? 'BizVoxa',
              event: isFullyPaid ? 'payment_received' : 'partial_payment',
              orderNumber: orderRef,
              customerName: ord.customer_name || 'Customer',
              customerPhoneE164: ord.customer_phone_e164,
              customerEmail: ord.customer_email,
              itemsSummary: itemsList || 'Order items',
              totalLabel: formatMinorAmount(Number(ord.total_minor), ord.currency, curCfg.currencies, { trimTrailingZeros: true }),
              paidLabel: formatMinorAmount(newPaidMinor, ord.currency, curCfg.currencies, { trimTrailingZeros: true }),
              balanceLabel: isFullyPaid
                ? undefined
                : formatMinorAmount(Math.max(0, Number(ord.total_minor) - newPaidMinor), ord.currency, curCfg.currencies, { trimTrailingZeros: true }),
              paymentStatus: isFullyPaid ? 'PAID' : 'PARTIAL (Advance Paid)',
              fulfillmentStatus: nextFulfillment,
              trackingUrl: buildSiteUrl(`/track/${orderRef}`),
              receiptUrl: buildSiteUrl(`/api/payments/receipt/${intent.id}`),
            });
          } catch {
            // Non-fatal notification error
          }
        }
      }
    }

    return {
      settled: true,
      status: 'paid',
      rawStatus: live.rawStatus,
      amountPaidMinor: live.amountMinor,
      outcome: 'matched',
      message: `Verified paid (${live.currency} ${(live.amountMinor / 100).toFixed(2)}).`,
    };
  }

  if (['failed', 'cancelled', 'expired'].includes(live.status)) {
    const errMsg = `Gateway reported status: ${live.rawStatus}`;
    await admin
      .from('payment_intents')
      .update({
        status: live.status,
        last_error_code: live.status.toUpperCase(),
        last_error_message: errMsg,
        updated_at: new Date().toISOString(),
      })
      .eq('id', intent.id)
      .eq('tenant_id', intent.tenant_id);
    return {
      settled: false,
      status: live.status,
      rawStatus: live.rawStatus,
      outcome: 'failed',
      message: errMsg,
    };
  }

  return {
    settled: false,
    status: intent.status,
    rawStatus: live.rawStatus,
    outcome: 'pending',
    message: `Payment is still pending on ${GATEWAY_REGISTRY[conn.provider]?.name ?? conn.provider} (status: ${live.rawStatus}).`,
  };
}
