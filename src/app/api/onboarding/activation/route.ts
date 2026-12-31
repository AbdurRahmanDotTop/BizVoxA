import crypto from 'node:crypto';
import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { createClient } from '@/lib/supabase/server';
import { createServiceClient } from '@/lib/supabase/service';
import { resolveSiteOrigin } from '@/lib/config/site-url';
import {
  activateTenantAfterVerifiedPayment,
  getSuperAdminEmails,
  syncTenantEmailVerification,
} from '@/lib/activation/gate';
import { sendLifecycleEmail } from '@/lib/email/templates';
import {
  GatewayDiagnosticError,
  createRealCheckoutSession,
  verifyGatewayTransactionStatus,
  type DecryptedConnectionRow,
} from '@/lib/payments/checkout-engine';
import { reconcileVerifiedPayment } from '@/lib/payments/adapter';
import { ALL_PAYMENT_PROVIDERS, GATEWAY_REGISTRY } from '@/lib/payments/registry';
import { computePayableBreakdown } from '@/lib/payments/payable-summary';
import type { PaymentProvider } from '@/lib/payments/adapter';

const SubmitActivationSchema = z.object({
  planId: z.string().uuid(),
  billingInterval: z.enum(['monthly', 'quarterly', 'annual']).default('monthly'),
  currency: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/),
  provider: z.enum(ALL_PAYMENT_PROVIDERS as [string, ...string[]]),
  connectionId: z.string().uuid().optional(),
  utrReference: z.string().trim().max(200).optional(),
  proofStoragePath: z.string().trim().max(400).optional(),
});

/**
 * Onboarding Account Activation API (Independent Email + Payment Verification Gate).
 * - GET: returns live email verification, payment status, activation status, active plans & platform payment options.
 * - POST: creates an activation payment intent (online gateway OR manual UPI/QR/Bank/Cash + UTR/proof).
 *         Manual methods ALWAYS enter `pending_manual_review` — NEVER auto-activate!
 */
export async function GET(request: NextRequest) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const isExplicitCheck = request.nextUrl.searchParams.get('check') === 'true';
  const admin = createServiceClient();

  // Read live Auth record directly (never rely solely on a possibly stale JWT cookie claim!)
  const { data: liveAuthUser } = await admin.auth.admin.getUserById(user.id).catch(() => ({ data: null }));
  const liveEmailConfirmed = Boolean(liveAuthUser?.user?.email_confirmed_at ?? user.email_confirmed_at);

  let snapshot = await syncTenantEmailVerification(user.id, liveEmailConfirmed);
  let gatewayChecked = false;
  let gatewayMessage: string | null = null;

  // On explicit Check Status / Refresh Status, reconcile the latest pending online gateway intent live!
  if (isExplicitCheck && snapshot && !snapshot.canAccessDashboard) {
    const { data: pendingGateway } = await admin
      .from('platform_payment_intents')
      .select('id, platform_invoice_id, connection_id, provider, provider_reference_id, idempotency_key, plan_id, billing_interval, amount_minor, currency')
      .eq('tenant_id', snapshot.tenantId)
      .eq('status', 'created')
      .not('provider_reference_id', 'is', null)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    if (pendingGateway?.provider_reference_id && pendingGateway.connection_id) {
      const { data: conn } = await admin
        .from('platform_payment_provider_connections')
        .select('id, provider, environment, display_label, key_id_enc, key_secret_enc, webhook_secret_enc, public_config, is_active')
        .eq('id', pendingGateway.connection_id)
        .maybeSingle();
      if (conn?.is_active) {
        try {
          gatewayChecked = true;
          const st = await verifyGatewayTransactionStatus({
            conn: conn as DecryptedConnectionRow,
            providerReferenceId: pendingGateway.provider_reference_id,
          });
          if (st.status === 'paid') {
            const recon = reconcileVerifiedPayment({
              intentAmountMinor: Number(pendingGateway.amount_minor),
              intentCurrency: pendingGateway.currency,
              intentReferenceId: 'matched',
              bookingHoldExpired: false,
              providerStatus: 'paid',
              providerAmountMinor: st.amountMinor,
              providerCurrency: st.currency,
              providerReferenceId: 'matched',
            });
            if (recon.outcome === 'matched') {
              await admin
                .from('platform_payment_intents')
                .update({
                  status: 'paid',
                  amount_paid_minor: st.amountMinor,
                  last_error_code: null,
                  last_error_message: null,
                  updated_at: new Date().toISOString(),
                })
                .eq('id', pendingGateway.id);
              if (pendingGateway.platform_invoice_id) {
                await admin.from('platform_invoices').update({ status: 'paid' }).eq('id', pendingGateway.platform_invoice_id);
                await admin.from('platform_payments').insert({
                  platform_invoice_id: pendingGateway.platform_invoice_id,
                  tenant_id: snapshot.tenantId,
                  amount_minor: st.amountMinor,
                  currency: st.currency,
                  provider_reference: pendingGateway.provider_reference_id,
                });
              }
              await activateTenantAfterVerifiedPayment({
                tenantId: snapshot.tenantId,
                planId: pendingGateway.plan_id,
                billingInterval: pendingGateway.billing_interval ?? 'monthly',
                source: 'verified_gateway_webhook',
                referenceNote: `${pendingGateway.provider}_status:${pendingGateway.provider_reference_id}`,
                amountLabel: `${pendingGateway.currency} ${(Number(pendingGateway.amount_minor) / 100).toFixed(2)}`,
              });
              snapshot = await syncTenantEmailVerification(user.id, liveEmailConfirmed);
              gatewayMessage = `Payment confirmed by ${GATEWAY_REGISTRY[pendingGateway.provider as PaymentProvider]?.name ?? pendingGateway.provider}! Account activation updated.`;
            } else {
              gatewayMessage = `Payment mismatch detected (${recon.outcome}). Flagged for admin review.`;
            }
          } else if (st.status === 'failed' || st.status === 'cancelled' || st.status === 'expired') {
            await admin
              .from('platform_payment_intents')
              .update({
                status: st.status,
                rejection_reason: `Gateway reported status: ${st.rawStatus}`,
                last_error_code: st.status.toUpperCase(),
                last_error_message: `Gateway reported status: ${st.rawStatus}`,
                updated_at: new Date().toISOString(),
              })
              .eq('id', pendingGateway.id);
            gatewayMessage = `${GATEWAY_REGISTRY[pendingGateway.provider as PaymentProvider]?.name ?? pendingGateway.provider} reported "${st.rawStatus}". Please retry payment.`;
          }
        } catch (err) {
          gatewayMessage =
            err instanceof GatewayDiagnosticError
              ? err.userMessage
              : 'Unable to reach the payment gateway status endpoint right now. Please try again shortly.';
        }
      }
    }
  }

  const [plansRes, pricesRes, gatewaysRes, historyRes, invoicesRes] = await Promise.all([
    admin.from('plans').select('id, code, name, description, is_custom_quote, currency, monthly_price_minor, annual_price_minor').eq('is_public', true).eq('is_active', true).order('sort_order', { ascending: true }),
    admin.from('plan_prices').select('plan_id, currency_code, monthly_price_minor, annual_price_minor').eq('is_active', true),
    admin
      .from('platform_payment_provider_connections')
      .select('id, provider, environment, display_label, public_config, is_default, health_status, last_error')
      .eq('is_active', true)
      .order('is_default', { ascending: false }),
    snapshot
      ? admin
          .from('platform_payment_intents')
          .select('id, platform_invoice_id, provider, provider_reference_id, purpose, amount_minor, currency, status, checkout_url, checkout_mode, gateway_payload_meta, last_error_code, last_error_message, offline_reference_note, payment_proof_path, rejection_reason, plan_id, billing_interval, verified_at, created_at, idempotency_key')
          .eq('tenant_id', snapshot.tenantId)
          .order('created_at', { ascending: false })
          .limit(50)
      : Promise.resolve({ data: [] }),
    snapshot
      ? admin
          .from('platform_invoices')
          .select('id, invoice_number, total_minor, currency, status, issued_at')
          .eq('tenant_id', snapshot.tenantId)
          .order('issued_at', { ascending: false })
          .limit(50)
      : Promise.resolve({ data: [] }),
  ]);

  const planNameById = new Map((plansRes.data ?? []).map((p) => [p.id, p.name]));
  const invNumberById = new Map((invoicesRes.data ?? []).map((iv) => [iv.id, iv.invoice_number]));

  const history = await Promise.all(
    (historyRes.data ?? []).map(async (item) => {
      let proofSignedUrl: string | null = null;
      if (item.payment_proof_path) {
        const { data: signed } = await admin.storage.from('payment-media').createSignedUrl(item.payment_proof_path, 600);
        proofSignedUrl = signed?.signedUrl ?? null;
      }
      return {
        ...item,
        planName: item.plan_id ? (planNameById.get(item.plan_id) ?? 'Subscription Plan') : 'Subscription Plan',
        submissionRef: (item.platform_invoice_id ? invNumberById.get(item.platform_invoice_id) : null) ?? item.idempotency_key,
        proofSignedUrl,
      };
    })
  );

  // Attach short-lived signed QR preview URLs for platform UPI QR connections
  const paymentOptions = await Promise.all(
    (gatewaysRes.data ?? []).map(async (g) => {
      const cfg = (g.public_config ?? {}) as Record<string, unknown>;
      let qrSignedUrl: string | null = null;
      if (typeof cfg.qrStoragePath === 'string' && cfg.qrStoragePath.startsWith('platform/qr/')) {
        const { data: signed } = await admin.storage.from('payment-media').createSignedUrl(cfg.qrStoragePath, 600);
        qrSignedUrl = signed?.signedUrl ?? null;
      }
      return { ...g, qrSignedUrl };
    })
  );

  const latestPending = history.find((h) => h.status === 'offline_awaiting_verification');
  const latestRejected = history.find((h) => h.status === 'failed' || h.status === 'rejected');
  let statusSummary: 'active' | 'pending_email' | 'pending_manual_review' | 'pending_payment' | 'rejected' | 'suspended' = 'pending_payment';
  let statusMessage = 'Submit your subscription payment details below to continue workspace activation.';

  if (snapshot?.canAccessDashboard) {
    statusSummary = 'active';
    statusMessage = 'Your email and subscription payment are both verified — your workspace is active!';
  } else if (snapshot?.accountActivationStatus === 'suspended') {
    statusSummary = 'suspended';
    statusMessage = 'This workspace is currently suspended. Contact Support@BizVoxa.Top for assistance.';
  } else if (snapshot?.accountActivationStatus === 'rejected') {
    statusSummary = 'rejected';
    statusMessage = `Payment rejected: ${snapshot.rejectionReason ?? latestRejected?.rejection_reason ?? 'Please resubmit valid payment details and proof.'}`;
  } else if (latestPending || snapshot?.paymentVerificationStatus === 'pending_manual_review') {
    statusSummary = 'pending_manual_review';
    statusMessage = latestPending
      ? `Status checked: Payment ${latestPending.submissionRef} (UTR: ${latestPending.offline_reference_note ?? 'N/A'}) is still pending Super Admin verification.`
      : 'Status checked: Your manual payment is pending Super Admin verification.';
  } else if (!snapshot?.emailVerified) {
    statusSummary = 'pending_email';
    statusMessage = 'Email verification is still pending. Open the verification link sent to your email address (or resend it).';
  }
  if (gatewayMessage) statusMessage = gatewayMessage;

  return NextResponse.json({
    activation: snapshot,
    userEmail: liveAuthUser?.user?.email ?? user.email,
    authEmailConfirmed: liveEmailConfirmed,
    checkedAt: new Date().toISOString(),
    gatewayChecked,
    statusSummary,
    statusMessage,
    plans: plansRes.data ?? [],
    planPrices: pricesRes.data ?? [],
    paymentOptions,
    history,
    invoices: invoicesRes.data ?? [],
  });
}

export async function POST(request: NextRequest) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const snapshot = await syncTenantEmailVerification(user.id, Boolean(user.email_confirmed_at));
  if (!snapshot) return NextResponse.json({ error: 'Tenant workspace not found.' }, { status: 404 });

  // Note: Users may submit Step 3 payment BEFORE or AFTER Step 4 email verification.
  // Activation STILL requires BOTH verified email AND verified payment independently!

  const parsed = SubmitActivationSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: 'Invalid activation submission', issues: parsed.error.flatten().fieldErrors }, { status: 400 });
  }

  const admin = createServiceClient();
  const [{ data: plan }, { data: planPrice }] = await Promise.all([
    admin.from('plans').select('id, name, monthly_price_minor, annual_price_minor, currency').eq('id', parsed.data.planId).maybeSingle(),
    admin.from('plan_prices').select('monthly_price_minor, annual_price_minor').eq('plan_id', parsed.data.planId).eq('currency_code', parsed.data.currency).maybeSingle(),
  ]);

  if (!plan) return NextResponse.json({ error: 'Selected plan not found.' }, { status: 404 });

  // Authoritative server-side price lookup — NEVER trust client amount!
  const rawPrice =
    parsed.data.billingInterval === 'annual'
      ? (planPrice?.annual_price_minor ?? (plan.currency === parsed.data.currency ? plan.annual_price_minor : null))
      : (planPrice?.monthly_price_minor ?? (plan.currency === parsed.data.currency ? plan.monthly_price_minor : null));

  const baseMinor = rawPrice !== null && Number(rawPrice) > 0 ? Number(rawPrice) : null;
  if (baseMinor === null) {
    return NextResponse.json(
      { error: `No published price configured yet for ${plan.name} in ${parsed.data.currency}. Contact BizVoxa Super Admin.` },
      { status: 409 }
    );
  }
  const payable = computePayableBreakdown({ baseMinor, currency: parsed.data.currency });
  const amountMinor = payable.totalMinor;

  const providerKey = parsed.data.provider as PaymentProvider;
  const isManual = GATEWAY_REGISTRY[providerKey].isOffline;
  if (isManual && (!parsed.data.utrReference || parsed.data.utrReference.length < 3)) {
    return NextResponse.json(
      { error: 'Transaction reference / UTR number (min 3 characters) is required for manual payment submission.' },
      { status: 400 }
    );
  }

  // Duplicate submission safeguard: block identical pending UTR for the same tenant!
  if (isManual && parsed.data.utrReference) {
    const { data: dup } = await admin
      .from('platform_payment_intents')
      .select('id, status')
      .eq('tenant_id', snapshot.tenantId)
      .eq('status', 'offline_awaiting_verification')
      .ilike('offline_reference_note', parsed.data.utrReference.trim())
      .limit(1)
      .maybeSingle();
    if (dup) {
      return NextResponse.json(
        { error: `A payment submission with reference "${parsed.data.utrReference}" is already pending verification.` },
        { status: 409 }
      );
    }
  }

  const invNumber = `BVX-ACT-${new Date().getUTCFullYear()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
  const { data: inv, error: invErr } = await admin
    .from('platform_invoices')
    .insert({
      tenant_id: snapshot.tenantId,
      invoice_number: invNumber,
      total_minor: amountMinor,
      currency: parsed.data.currency,
      status: 'open',
    })
    .select('id, invoice_number')
    .single();

  if (invErr || !inv) return NextResponse.json({ error: 'Could not create activation invoice.' }, { status: 500 });

  const idempotencyKey = `act-${snapshot.tenantId}-${inv.id}`;
  const publicToken = crypto.randomBytes(24).toString('base64url');
  const publicTokenHash = crypto.createHash('sha256').update(publicToken).digest('hex');

  const { data: intent, error: intErr } = await admin
    .from('platform_payment_intents')
    .insert({
      tenant_id: snapshot.tenantId,
      platform_invoice_id: inv.id,
      connection_id: parsed.data.connectionId ?? null,
      provider: providerKey,
      purpose: 'subscription',
      amount_minor: amountMinor,
      currency: parsed.data.currency,
      status: isManual ? 'offline_awaiting_verification' : 'created',
      checkout_mode: isManual ? 'manual' : null,
      idempotency_key: idempotencyKey,
      public_token_hash: publicTokenHash,
      offline_reference_note: parsed.data.utrReference ?? null,
      payment_proof_path: parsed.data.proofStoragePath ?? null,
      is_activation_payment: true,
      plan_id: plan.id,
      billing_interval: parsed.data.billingInterval,
    })
    .select('id, status, amount_minor, currency')
    .single();

  if (intErr || !intent) return NextResponse.json({ error: 'Could not record activation payment intent.' }, { status: 500 });

  // ONLINE GATEWAY: Actually create a REAL checkout session/order against the official API!
  if (!isManual) {
    let connQuery = admin
      .from('platform_payment_provider_connections')
      .select('id, provider, environment, display_label, key_id_enc, key_secret_enc, webhook_secret_enc, public_config, is_active')
      .eq('provider', providerKey)
      .eq('is_active', true);
    if (parsed.data.connectionId) connQuery = connQuery.eq('id', parsed.data.connectionId);
    const { data: conn } = await connQuery.order('is_default', { ascending: false }).limit(1).maybeSingle();

    if (!conn) {
      await admin
        .from('platform_payment_intents')
        .update({
          status: 'failed',
          last_error_code: 'CONFIGURATION_INVALID',
          last_error_message: `No active ${GATEWAY_REGISTRY[providerKey].name} connection found.`,
          updated_at: new Date().toISOString(),
        })
        .eq('id', intent.id);
      return NextResponse.json(
        {
          error: `${GATEWAY_REGISTRY[providerKey].name} is not active or configured yet. Choose another payment method or contact Support@BizVoxa.Top.`,
          errorCode: 'CONFIGURATION_INVALID',
          submissionRef: inv.invoice_number,
        },
        { status: 422 }
      );
    }

    const origin = resolveSiteOrigin(request);
    const callbackUrl = `${origin}/payments/result/${publicToken}`;
    const cancelUrl = `${origin}/onboarding/activate?cancelled=1&ref=${encodeURIComponent(inv.invoice_number)}`;
    try {
      const session = await createRealCheckoutSession({
        conn: conn as DecryptedConnectionRow,
        referenceId: inv.invoice_number,
        amountMinor,
        currency: parsed.data.currency,
        description: `BizVoxa ${plan.name} (${parsed.data.billingInterval}) Activation`,
        customerName: typeof user.user_metadata?.full_name === 'string' && user.user_metadata.full_name.trim()
          ? user.user_metadata.full_name.trim()
          : snapshot.tenantName,
        customerEmail: user.email,
        callbackUrl,
        cancelUrl,
        idempotencyKey,
      });

      await admin
        .from('platform_payment_intents')
        .update({
          connection_id: conn.id,
          provider_reference_id: session.providerReferenceId,
          checkout_url: session.checkoutUrl,
          checkout_mode: session.checkoutMode,
          gateway_payload_meta: session.gatewayPayloadMeta,
          expires_at: session.expiresAtIso,
          last_error_code: null,
          last_error_message: null,
          updated_at: new Date().toISOString(),
        })
        .eq('id', intent.id);

      await admin
        .from('tenants')
        .update({
          selected_plan_id: plan.id,
          payment_verification_status: 'pending_gateway',
          account_activation_status: 'pending_payment',
          activation_rejection_reason: null,
          updated_at: new Date().toISOString(),
        })
        .eq('id', snapshot.tenantId);

      return NextResponse.json(
        {
          ok: true,
          invoice: inv,
          intent: { ...intent, provider_reference_id: session.providerReferenceId },
          mode: 'gateway_checkout',
          checkoutMode: session.checkoutMode,
          checkoutUrl: session.checkoutUrl,
          gatewayPayloadMeta: session.gatewayPayloadMeta,
          resultPath: `/payments/result/${publicToken}`,
          submissionRef: inv.invoice_number,
          payable,
          message:
            session.checkoutMode === 'razorpay_modal'
              ? `Opening Razorpay Checkout for Ref ${inv.invoice_number}...`
              : session.checkoutMode === 'payu_form'
                ? `Redirecting to PayU secure checkout for Ref ${inv.invoice_number}...`
                : `Redirecting to ${GATEWAY_REGISTRY[providerKey].name} checkout for Ref ${inv.invoice_number}...`,
        },
        { status: 201 }
      );
    } catch (err) {
      const diag =
        err instanceof GatewayDiagnosticError
          ? err
          : new GatewayDiagnosticError(
              'SESSION_FAILED',
              `Could not start ${GATEWAY_REGISTRY[providerKey].name} checkout right now.`,
              err instanceof Error ? err.message : 'Unknown error',
              502,
              true
            );

      await Promise.all([
        admin
          .from('platform_payment_intents')
          .update({
            status: 'failed',
            last_error_code: diag.code,
            last_error_message: diag.adminDiagnostic.slice(0, 400),
            rejection_reason: diag.userMessage.slice(0, 300),
            updated_at: new Date().toISOString(),
          })
          .eq('id', intent.id),
        admin
          .from('platform_payment_provider_connections')
          .update({
            health_status: diag.code === 'CONFIGURATION_INVALID' || diag.code === 'AUTH_FAILED' ? 'configuration_invalid' : 'error',
            last_error: diag.adminDiagnostic.slice(0, 400),
            updated_at: new Date().toISOString(),
          })
          .eq('id', conn.id),
      ]);

      return NextResponse.json(
        {
          ok: false,
          error: diag.userMessage,
          errorCode: diag.code,
          retryable: diag.retryable,
          submissionRef: inv.invoice_number,
        },
        { status: diag.httpStatus }
      );
    }
  }

  await admin
    .from('tenants')
    .update({
      selected_plan_id: plan.id,
      payment_verification_status: 'pending_manual_review',
      account_activation_status: 'pending_review',
      activation_rejection_reason: null,
      updated_at: new Date().toISOString(),
    })
    .eq('id', snapshot.tenantId);

  // Notify user & Super Admin via branded BizVoxa emails (best effort)
  const amountLabel = `${parsed.data.currency} ${(amountMinor / 100).toFixed(2)}`;
  const ownerName = typeof user.user_metadata?.full_name === 'string' ? user.user_metadata.full_name : undefined;
  if (user.email) {
    await sendLifecycleEmail(
      'payment_pending_review',
      { email: user.email, name: ownerName },
      {
        companyName: snapshot.tenantName,
        planName: plan.name,
        amountLabel,
        paymentMethod: GATEWAY_REGISTRY[providerKey].name,
        referenceId: parsed.data.utrReference,
      }
    ).catch(() => null);
  }
  const adminEmails = await getSuperAdminEmails();
  await Promise.all(
    adminEmails.map((email) =>
      sendLifecycleEmail(
        'admin_manual_payment_alert',
        { email },
        {
          companyName: snapshot.tenantName,
          userEmail: user.email,
          planName: plan.name,
          amountLabel,
          paymentMethod: GATEWAY_REGISTRY[providerKey].name,
          referenceId: parsed.data.utrReference,
        }
      ).catch(() => null)
    )
  );

  return NextResponse.json(
    {
      ok: true,
      invoice: inv,
      intent,
      mode: 'manual_review',
      submissionRef: inv.invoice_number,
      payable,
      message: `Payment submitted successfully! Reference ID: ${inv.invoice_number}. Your account will activate once a BizVoxa admin verifies the transaction and your email is confirmed.`,
    },
    { status: 201 }
  );
}
