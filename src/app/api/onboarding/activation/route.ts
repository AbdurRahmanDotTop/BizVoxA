import crypto from 'node:crypto';
import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { createClient } from '@/lib/supabase/server';
import { createServiceClient } from '@/lib/supabase/service';
import {
  getSuperAdminEmails,
  syncTenantEmailVerification,
} from '@/lib/activation/gate';
import { sendLifecycleEmail } from '@/lib/email/templates';
import { ALL_PAYMENT_PROVIDERS, GATEWAY_REGISTRY } from '@/lib/payments/registry';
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
export async function GET() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const snapshot = await syncTenantEmailVerification(user.id, Boolean(user.email_confirmed_at));
  const admin = createServiceClient();

  const [plansRes, pricesRes, gatewaysRes] = await Promise.all([
    admin.from('plans').select('id, code, name, description, is_custom_quote, currency, monthly_price_minor, annual_price_minor').eq('is_public', true).eq('is_active', true).order('sort_order', { ascending: true }),
    admin.from('plan_prices').select('plan_id, currency_code, monthly_price_minor, annual_price_minor').eq('is_active', true),
    admin
      .from('platform_payment_provider_connections')
      .select('id, provider, environment, display_label, public_config, is_default')
      .eq('is_active', true)
      .order('is_default', { ascending: false }),
  ]);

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

  return NextResponse.json({
    activation: snapshot,
    userEmail: user.email,
    authEmailConfirmed: Boolean(user.email_confirmed_at),
    plans: plansRes.data ?? [],
    planPrices: pricesRes.data ?? [],
    paymentOptions,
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

  const amountMinor = rawPrice !== null && Number(rawPrice) > 0 ? Number(rawPrice) : null;
  if (amountMinor === null) {
    return NextResponse.json(
      { error: `No published price configured yet for ${plan.name} in ${parsed.data.currency}. Contact BizVoxa Super Admin.` },
      { status: 409 }
    );
  }

  const providerKey = parsed.data.provider as PaymentProvider;
  const isManual = GATEWAY_REGISTRY[providerKey].isOffline;
  if (isManual && (!parsed.data.utrReference || parsed.data.utrReference.length < 3)) {
    return NextResponse.json(
      { error: 'Transaction reference / UTR number (min 3 characters) is required for manual payment submission.' },
      { status: 400 }
    );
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
      idempotency_key: idempotencyKey,
      offline_reference_note: parsed.data.utrReference ?? null,
      payment_proof_path: parsed.data.proofStoragePath ?? null,
      is_activation_payment: true,
      plan_id: plan.id,
      billing_interval: parsed.data.billingInterval,
    })
    .select('id, status, amount_minor, currency')
    .single();

  if (intErr || !intent) return NextResponse.json({ error: 'Could not record activation payment intent.' }, { status: 500 });

  await admin
    .from('tenants')
    .update({
      selected_plan_id: plan.id,
      payment_verification_status: isManual ? 'pending_manual_review' : 'pending_gateway',
      account_activation_status: isManual ? 'pending_review' : 'pending_payment',
      activation_rejection_reason: null,
      updated_at: new Date().toISOString(),
    })
    .eq('id', snapshot.tenantId);

  // Notify user & Super Admin via branded BizVoxa emails (best effort)
  if (isManual) {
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
  }

  return NextResponse.json(
    {
      ok: true,
      invoice: inv,
      intent,
      mode: isManual ? 'manual_review' : 'gateway_pending',
      message: isManual
        ? 'Payment details & proof submitted. Your account will activate once a BizVoxa admin verifies the transaction and your email is confirmed.'
        : 'Activation intent created. Account activates automatically only after the gateway webhook confirms verified payment and your email is confirmed.',
    },
    { status: 201 }
  );
}
