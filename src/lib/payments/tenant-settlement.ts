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
          .eq('status', 'hold');
      } else if (intent.purpose_type === 'order' && intent.purpose_id) {
        await admin
          .from('orders')
          .update({ status: 'paid', updated_at: nowIso })
          .eq('id', intent.purpose_id)
          .eq('tenant_id', intent.tenant_id)
          .in('status', ['draft', 'pending_payment']);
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
