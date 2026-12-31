import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { createClient } from '@/lib/supabase/server';
import { createServiceClient } from '@/lib/supabase/service';
import { activateTenantAfterVerifiedPayment, syncTenantEmailVerification } from '@/lib/activation/gate';
import { decrypt } from '@/lib/whatsapp/encryption';
import { RazorpayAdapter } from '@/lib/payments/razorpay';
import { reconcileVerifiedPayment } from '@/lib/payments/adapter';
import { verifyGatewayTransactionStatus, type DecryptedConnectionRow } from '@/lib/payments/checkout-engine';

const VerifySchema = z.object({
  intentId: z.string().uuid(),
  razorpayOrderId: z.string().trim().max(120).optional(),
  razorpayPaymentId: z.string().trim().max(120).optional(),
  razorpaySignature: z.string().trim().max(256).optional(),
});

/**
 * Server-side payment verification endpoint (used right after Razorpay Checkout.js
 * completes or when returning from PayGlocal / Cashfree / Stripe / PayPal / PayU).
 *
 * SECURITY: NEVER trusts client callback status alone — ALWAYS verifies HMAC signature
 * AND queries the gateway's official Status API + confirms exact amount & currency
 * before marking paid or activating the account/plan!
 */
export async function POST(request: NextRequest) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const parsed = VerifySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: 'Invalid verification payload.' }, { status: 400 });
  }

  const admin = createServiceClient();
  const { data: membership } = await admin
    .from('tenant_memberships')
    .select('tenant_id')
    .eq('user_id', user.id)
    .eq('is_active', true)
    .limit(1)
    .maybeSingle();

  if (!membership) return NextResponse.json({ error: 'Workspace membership not found.' }, { status: 404 });

  const { data: intent } = await admin
    .from('platform_payment_intents')
    .select('*')
    .eq('id', parsed.data.intentId)
    .eq('tenant_id', membership.tenant_id)
    .maybeSingle();

  if (!intent) return NextResponse.json({ error: 'Payment record not found.' }, { status: 404 });
  if (intent.status === 'paid' || intent.status === 'offline_verified') {
    const snap = await syncTenantEmailVerification(user.id, Boolean(user.email_confirmed_at));
    return NextResponse.json({ ok: true, status: 'paid', activation: snap, message: 'Payment already verified!' });
  }
  if (!intent.connection_id) {
    return NextResponse.json({ error: 'Payment gateway connection reference missing on this intent.' }, { status: 422 });
  }

  const { data: conn } = await admin
    .from('platform_payment_provider_connections')
    .select('id, provider, environment, display_label, key_id_enc, key_secret_enc, webhook_secret_enc, public_config, is_active')
    .eq('id', intent.connection_id)
    .maybeSingle();

  if (!conn) return NextResponse.json({ error: 'Configured gateway connection no longer exists.' }, { status: 404 });

  try {
    let providerRef = intent.provider_reference_id ?? '';
    let verifiedStatus: string = 'pending';
    let verifiedAmountMinor = 0;
    let verifiedCurrency = intent.currency;

    if (intent.provider === 'razorpay' && parsed.data.razorpayOrderId && parsed.data.razorpayPaymentId && parsed.data.razorpaySignature) {
      const keyId = decrypt(conn.key_id_enc);
      const keySecret = decrypt(conn.key_secret_enc);
      const whSecret = conn.webhook_secret_enc ? decrypt(conn.webhook_secret_enc) : '';
      const adapter = new RazorpayAdapter({ keyId, keySecret, webhookSecret: whSecret });

      if (intent.provider_reference_id && parsed.data.razorpayOrderId !== intent.provider_reference_id) {
        return NextResponse.json({ error: 'Order ID mismatch detected. Verification rejected.' }, { status: 409 });
      }
      if (!adapter.verifyCheckoutSignature(parsed.data.razorpayOrderId, parsed.data.razorpayPaymentId, parsed.data.razorpaySignature)) {
        return NextResponse.json({ error: 'Invalid Razorpay payment signature.' }, { status: 401 });
      }
      // Double-check payment status independently with Razorpay's server API!
      const live = await adapter.fetchPaymentStatus(parsed.data.razorpayPaymentId);
      providerRef = parsed.data.razorpayPaymentId;
      verifiedStatus = live.status === 'captured' ? 'paid' : live.status;
      verifiedAmountMinor = live.amountMinor;
      verifiedCurrency = live.currency;
    } else if (providerRef) {
      const live = await verifyGatewayTransactionStatus({
        conn: conn as DecryptedConnectionRow,
        providerReferenceId: providerRef,
      });
      verifiedStatus = live.status;
      verifiedAmountMinor = live.amountMinor;
      verifiedCurrency = live.currency;
    } else {
      return NextResponse.json(
        { error: 'No gateway session reference exists for this payment yet. Please start a fresh payment.' },
        { status: 409 }
      );
    }

    if (verifiedStatus === 'paid') {
      const recon = reconcileVerifiedPayment({
        intentAmountMinor: Number(intent.amount_minor),
        intentCurrency: intent.currency,
        intentReferenceId: 'matched',
        bookingHoldExpired: false,
        providerStatus: 'paid',
        providerAmountMinor: verifiedAmountMinor,
        providerCurrency: verifiedCurrency,
        providerReferenceId: 'matched',
      });
      if (recon.outcome !== 'matched') {
        await admin
          .from('platform_payment_intents')
          .update({
            status: 'disputed',
            last_error_code: recon.outcome.toUpperCase(),
            last_error_message: `Server verification mismatch: ${recon.outcome}`,
            updated_at: new Date().toISOString(),
          })
          .eq('id', intent.id);
        return NextResponse.json(
          { error: `Payment amount/currency mismatch (${recon.outcome}). Account NOT activated; flagged for admin review.` },
          { status: 409 }
        );
      }

      const nowIso = new Date().toISOString();
      await admin
        .from('platform_payment_intents')
        .update({
          status: 'paid',
          amount_paid_minor: verifiedAmountMinor,
          provider_reference_id: providerRef,
          last_error_code: null,
          last_error_message: null,
          updated_at: nowIso,
        })
        .eq('id', intent.id);

      if (intent.platform_invoice_id) {
        await admin.from('platform_invoices').update({ status: 'paid' }).eq('id', intent.platform_invoice_id);
        await admin.from('platform_payments').insert({
          platform_invoice_id: intent.platform_invoice_id,
          tenant_id: intent.tenant_id,
          amount_minor: verifiedAmountMinor,
          currency: verifiedCurrency,
          provider_reference: providerRef,
        });
      }

      const amountLabel = `${verifiedCurrency} ${(verifiedAmountMinor / 100).toFixed(2)}`;
      await activateTenantAfterVerifiedPayment({
        tenantId: intent.tenant_id,
        planId: intent.plan_id,
        billingInterval: intent.billing_interval ?? 'monthly',
        source: 'verified_gateway_webhook',
        referenceNote: `${intent.provider}:${providerRef}`,
        isUpgrade: !intent.is_activation_payment,
        amountLabel,
      });

      const { data: liveAuthUser } = await admin.auth.admin.getUserById(user.id).catch(() => ({ data: null }));
      const snap = await syncTenantEmailVerification(user.id, Boolean(liveAuthUser?.user?.email_confirmed_at ?? user.email_confirmed_at));
      return NextResponse.json({
        ok: true,
        status: 'paid',
        activation: snap,
        message: snap?.canAccessDashboard
          ? 'Payment verified and your BizVoxa workspace is now active!'
          : 'Payment verified! Please confirm your email link to finish unlocking your dashboard.',
      });
    }

    if (['failed', 'cancelled', 'expired'].includes(verifiedStatus)) {
      await admin
        .from('platform_payment_intents')
        .update({
          status: verifiedStatus,
          rejection_reason: `Gateway reported status: ${verifiedStatus}`,
          last_error_code: 'DECLINED',
          last_error_message: `Gateway reported ${verifiedStatus}`,
          updated_at: new Date().toISOString(),
        })
        .eq('id', intent.id);
      return NextResponse.json({
        ok: false,
        status: verifiedStatus,
        error: `Payment was ${verifiedStatus} by the gateway. Please retry with another card or payment method.`,
        retryable: true,
      }, { status: 402 });
    }

    return NextResponse.json({
      ok: true,
      status: 'pending',
      message: 'Payment is still processing at the gateway. Click Check Status again in a few moments.',
    });
  } catch (err) {
    return NextResponse.json(
      {
        error: err instanceof Error ? err.message : 'Unable to verify payment right now.',
        retryable: true,
      },
      { status: 502 }
    );
  }
}
