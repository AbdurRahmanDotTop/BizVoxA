import crypto from 'node:crypto';
import { NextResponse, type NextRequest } from 'next/server';
import { createServiceClient } from '@/lib/supabase/service';
import { verifyGatewayTransactionStatus, type DecryptedConnectionRow } from '@/lib/payments/checkout-engine';
import { activateTenantAfterVerifiedPayment } from '@/lib/activation/gate';
import { reconcileVerifiedPayment } from '@/lib/payments/adapter';
import { checkRateLimit, getClientIp, rateLimitResponse } from '@/lib/rate-limit';

/**
 * Public Payment Status Verification Endpoint (scoped strictly by SHA-256 hash of `token`).
 * Reconciles pending online payments against the official gateway Status API —
 * NEVER trusts URL query parameters or browser state alone!
 */
export async function GET(
  request: NextRequest,
  context: { params: Promise<{ token: string }> }
) {
  const ip = getClientIp(request);
  const rl = checkRateLimit(`pay-result:${ip}`, { limit: 30, windowMs: 60_000 });
  if (!rl.success) {
    return rateLimitResponse(rl);
  }
  const { token } = await context.params;
  if (!token || token.length < 16) {
    return NextResponse.json({ error: 'Invalid payment reference token.' }, { status: 400 });
  }
  const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
  const admin = createServiceClient();

  // Check Platform payment intents first
  const { data: plat } = await admin
    .from('platform_payment_intents')
    .select('id, tenant_id, platform_invoice_id, connection_id, provider, provider_reference_id, purpose, plan_id, billing_interval, is_activation_payment, amount_minor, currency, status, checkout_url, last_error_message, created_at')
    .eq('public_token_hash', tokenHash)
    .maybeSingle();

  if (plat) {
    let status = plat.status;
    let errorMessage = plat.last_error_message;
    if (status === 'created' && plat.connection_id && plat.provider_reference_id) {
      const { data: conn } = await admin
        .from('platform_payment_provider_connections')
        .select('id, provider, environment, display_label, key_id_enc, key_secret_enc, webhook_secret_enc, public_config, is_active')
        .eq('id', plat.connection_id)
        .maybeSingle();
      if (conn?.is_active) {
        try {
          const live = await verifyGatewayTransactionStatus({
            conn: conn as DecryptedConnectionRow,
            providerReferenceId: plat.provider_reference_id,
          });
          if (live.status === 'paid') {
            const recon = reconcileVerifiedPayment({
              intentAmountMinor: Number(plat.amount_minor),
              intentCurrency: plat.currency,
              intentReferenceId: 'matched',
              bookingHoldExpired: false,
              providerStatus: 'paid',
              providerAmountMinor: live.amountMinor,
              providerCurrency: live.currency,
              providerReferenceId: 'matched',
            });
            if (recon.outcome === 'matched') {
              status = 'paid';
              await admin.from('platform_payment_intents').update({ status: 'paid', amount_paid_minor: live.amountMinor, updated_at: new Date().toISOString() }).eq('id', plat.id);
              if (plat.platform_invoice_id) {
                await admin.from('platform_invoices').update({ status: 'paid' }).eq('id', plat.platform_invoice_id);
              }
              await activateTenantAfterVerifiedPayment({
                tenantId: plat.tenant_id,
                planId: plat.plan_id,
                billingInterval: plat.billing_interval ?? 'monthly',
                source: 'verified_gateway_webhook',
                referenceNote: `${plat.provider}:${plat.provider_reference_id}`,
                isUpgrade: !plat.is_activation_payment,
                amountLabel: `${live.currency} ${(live.amountMinor / 100).toFixed(2)}`,
              });
            }
          } else if (['failed', 'cancelled', 'expired'].includes(live.status)) {
            status = live.status;
            errorMessage = `Gateway reported status: ${live.rawStatus}`;
            await admin.from('platform_payment_intents').update({ status: live.status, last_error_message: errorMessage, updated_at: new Date().toISOString() }).eq('id', plat.id);
          }
        } catch { /* keep pending safely */ }
      }
    }

    const { data: inv } = plat.platform_invoice_id
      ? await admin.from('platform_invoices').select('invoice_number').eq('id', plat.platform_invoice_id).maybeSingle()
      : { data: null };

    return NextResponse.json({
      scope: 'platform',
      intentId: plat.id,
      reference: inv?.invoice_number ?? plat.id.slice(0, 8),
      provider: plat.provider,
      amountMinor: Number(plat.amount_minor),
      currency: plat.currency,
      status,
      isActivation: plat.is_activation_payment,
      retryPath: plat.is_activation_payment ? '/onboarding/activate' : '/settings/billing',
      receiptPath: ['paid', 'offline_verified'].includes(status) ? `/api/payments/receipt/${plat.id}` : null,
      errorMessage,
      createdAt: plat.created_at,
    });
  }

  // Otherwise check Tenant customer payment intents (with full server-side reconciliation!)
  const { data: ten } = await admin
    .from('payment_intents')
    .select('id, tenant_id, connection_id, purpose_type, purpose_id, amount_minor, amount_paid_minor, currency, status, provider_reference_id, last_error_message, created_at')
    .eq('public_token_hash', tokenHash)
    .maybeSingle();

  if (ten) {
    let status = String(ten.status);
    let errorMessage = ten.last_error_message;
    let providerName: string | undefined;

    if (ten.connection_id) {
      const { data: conn } = await admin
        .from('payment_provider_connections')
        .select('id, tenant_id, provider, environment, display_label, key_id_enc, key_secret_enc, webhook_secret_enc, public_config, is_active')
        .eq('id', ten.connection_id)
        .eq('tenant_id', ten.tenant_id)
        .maybeSingle();
      if (conn) {
        providerName = conn.provider;
        if (['created', 'pending'].includes(status) && conn.is_active && ten.provider_reference_id) {
          const { reconcileAndSettleTenantIntent } = await import('@/lib/payments/tenant-settlement');
          const res = await reconcileAndSettleTenantIntent({
            admin,
            intent: ten,
            conn: conn as DecryptedConnectionRow,
          });
          status = res.status;
          if (!res.settled && res.outcome === 'failed') {
            errorMessage = res.message;
          }
        }
      }
    }

    return NextResponse.json({
      scope: 'tenant',
      intentId: ten.id,
      reference: ten.id.slice(0, 8).toUpperCase(),
      provider: providerName,
      amountMinor: Number(ten.amount_minor),
      currency: ten.currency,
      status,
      retryPath: '/payments?tab=overview',
      receiptPath: ['paid', 'offline_verified'].includes(status) ? `/api/payments/receipt/${ten.id}` : null,
      errorMessage,
      createdAt: ten.created_at,
    });
  }

  return NextResponse.json({ error: 'Payment reference not found or expired.' }, { status: 404 });
}
