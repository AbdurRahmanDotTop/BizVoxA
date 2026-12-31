import crypto from 'node:crypto';
import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { requirePermission } from '@/lib/tenancy/context';
import { toErrorResponse } from '@/lib/auth/account';
import { createServiceClient } from '@/lib/supabase/service';
import { ALL_PAYMENT_PROVIDERS, GATEWAY_REGISTRY } from '@/lib/payments/registry';
import { computePayableBreakdown } from '@/lib/payments/payable-summary';
import {
  GatewayDiagnosticError,
  createRealCheckoutSession,
  type DecryptedConnectionRow,
} from '@/lib/payments/checkout-engine';
import type { PaymentProvider } from '@/lib/payments/adapter';
import { getSuperAdminEmails } from '@/lib/activation/gate';
import { sendLifecycleEmail } from '@/lib/email/templates';
import { resolveSiteOrigin } from '@/lib/config/site-url';
import { getTenantFeatureMatrix } from '@/lib/billing/feature-access';
import { createClient } from '@/lib/supabase/server';

export const dynamic = 'force-dynamic';

const UpgradeRequestSchema = z.object({
  planId: z.string().uuid(),
  billingInterval: z.enum(['monthly', 'annual']).default('monthly'),
  currency: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/).default('INR'),
  provider: z.enum(ALL_PAYMENT_PROVIDERS as [string, ...string[]]),
  connectionId: z.string().uuid().optional(),
  utrReference: z.string().trim().max(200).optional(),
  proofStoragePath: z.string().trim().max(400).optional(),
});

/**
 * Tenant Subscription & Plan Upgrade API.
 * - GET: current plan + entitlements + live upgrade plans + platform payment options + tenant's own billing history.
 * - POST: initiates an upgrade payment intent. Subscription plan NEVER changes until verified gateway webhook OR Super Admin manual approval!
 */
export async function GET() {
  try {
    const ctx = await requirePermission('bookings:read').catch(async () => {
      // Fall back to resolved tenant context for billing page readability across roles
      const { resolveTenantContext } = await import('@/lib/tenancy/context');
      return resolveTenantContext();
    });
    const admin = createServiceClient();

    const [matrix, plansRes, pricesRes, gatewaysRes, intentsRes, invoicesRes] = await Promise.all([
      getTenantFeatureMatrix(ctx.tenantId),
      admin
        .from('plans')
        .select('id, code, name, description, is_custom_quote, currency, monthly_price_minor, annual_price_minor, sort_order')
        .eq('is_public', true)
        .eq('is_active', true)
        .order('sort_order', { ascending: true }),
      admin
        .from('plan_prices')
        .select('plan_id, currency_code, monthly_price_minor, annual_price_minor')
        .eq('is_active', true),
      admin
        .from('platform_payment_provider_connections')
        .select('id, provider, environment, display_label, public_config, is_default')
        .eq('is_active', true)
        .order('is_default', { ascending: false }),
      admin
        .from('platform_payment_intents')
        .select('id, platform_invoice_id, provider, provider_reference_id, purpose, amount_minor, currency, status, checkout_url, checkout_mode, gateway_payload_meta, last_error_code, last_error_message, offline_reference_note, payment_proof_path, rejection_reason, plan_id, billing_interval, is_activation_payment, verified_at, created_at, idempotency_key')
        .eq('tenant_id', ctx.tenantId)
        .order('created_at', { ascending: false })
        .limit(50),
      admin
        .from('platform_invoices')
        .select('id, invoice_number, total_minor, currency, status, issued_at')
        .eq('tenant_id', ctx.tenantId)
        .order('issued_at', { ascending: false })
        .limit(50),
    ]);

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

    const planNameMap = new Map((plansRes.data ?? []).map((p) => [p.id, p.name]));
    const invNumMap = new Map((invoicesRes.data ?? []).map((iv) => [iv.id, iv.invoice_number]));
    const enrichedIntents = await Promise.all(
      (intentsRes.data ?? []).map(async (item) => {
        let proofSignedUrl: string | null = null;
        if (item.payment_proof_path) {
          const { data: signed } = await admin.storage.from('payment-media').createSignedUrl(item.payment_proof_path, 600);
          proofSignedUrl = signed?.signedUrl ?? null;
        }
        return {
          ...item,
          planName: item.plan_id ? (planNameMap.get(item.plan_id) ?? 'Subscription Plan') : 'Subscription Plan',
          submissionRef: (item.platform_invoice_id ? invNumMap.get(item.platform_invoice_id) : null) ?? item.idempotency_key,
          proofSignedUrl,
        };
      })
    );

    const currentPlanId = matrix.currentPlan?.id ?? null;
    let currentPlanSortOrder: number | null =
      (plansRes.data ?? []).find((p) => p.id === currentPlanId)?.sort_order ?? null;
    if (currentPlanId && currentPlanSortOrder === null) {
      const { data: cpRow } = await admin.from('plans').select('sort_order').eq('id', currentPlanId).maybeSingle();
      currentPlanSortOrder = typeof cpRow?.sort_order === 'number' ? cpRow.sort_order : null;
    }

    return NextResponse.json({
      entitlements: matrix,
      currentPlanSortOrder,
      plans: plansRes.data ?? [],
      planPrices: pricesRes.data ?? [],
      paymentOptions,
      history: {
        intents: enrichedIntents,
        invoices: invoicesRes.data ?? [],
      },
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function POST(request: NextRequest) {
  try {
    const { resolveTenantContext } = await import('@/lib/tenancy/context');
    const ctx = await resolveTenantContext();
    if (!['owner', 'admin', 'finance'].includes(ctx.role)) {
      return NextResponse.json({ error: 'Only workspace owners, admins, or finance roles can request plan upgrades.' }, { status: 403 });
    }

    const parsed = UpgradeRequestSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json({ error: 'Invalid plan upgrade request', issues: parsed.error.flatten().fieldErrors }, { status: 400 });
    }

    const admin = createServiceClient();
    const [{ data: plan }, { data: planPrice }, { data: tenant }] = await Promise.all([
      admin.from('plans').select('id, code, name, monthly_price_minor, annual_price_minor, currency, is_custom_quote, is_active').eq('id', parsed.data.planId).maybeSingle(),
      admin.from('plan_prices').select('monthly_price_minor, annual_price_minor').eq('plan_id', parsed.data.planId).eq('currency_code', parsed.data.currency).maybeSingle(),
      admin.from('tenants').select('id, name').eq('id', ctx.tenantId).maybeSingle(),
    ]);

    if (!plan || !plan.is_active) return NextResponse.json({ error: 'Target plan not found or inactive.' }, { status: 404 });
    if (plan.is_custom_quote) return NextResponse.json({ error: 'Enterprise custom-quote plans require contacting Support@BizVoxa.Top.' }, { status: 400 });

    const rawPrice =
      parsed.data.billingInterval === 'annual'
        ? (planPrice?.annual_price_minor ?? (plan.currency === parsed.data.currency ? plan.annual_price_minor : null))
        : (planPrice?.monthly_price_minor ?? (plan.currency === parsed.data.currency ? plan.monthly_price_minor : null));

    const baseMinor = rawPrice !== null && Number(rawPrice) > 0 ? Number(rawPrice) : null;
    if (baseMinor === null) {
      return NextResponse.json({ error: `No published price configured for ${plan.name} in ${parsed.data.currency}.` }, { status: 409 });
    }
    const payable = computePayableBreakdown({ baseMinor, currency: parsed.data.currency });
    const amountMinor = payable.totalMinor;

    const providerKey = parsed.data.provider as PaymentProvider;
    const isManual = GATEWAY_REGISTRY[providerKey].isOffline;
    if (isManual && (!parsed.data.utrReference || parsed.data.utrReference.length < 3)) {
      return NextResponse.json({ error: 'UTR / transaction reference number (min 3 characters) is required for manual upgrade payment.' }, { status: 400 });
    }

    if (isManual && parsed.data.utrReference) {
      const { data: dup } = await admin
        .from('platform_payment_intents')
        .select('id')
        .eq('tenant_id', ctx.tenantId)
        .eq('status', 'offline_awaiting_verification')
        .ilike('offline_reference_note', parsed.data.utrReference.trim())
        .limit(1)
        .maybeSingle();
      if (dup) {
        return NextResponse.json({ error: `A payment submission with reference "${parsed.data.utrReference}" is already pending verification.` }, { status: 409 });
      }
    }

    const invNumber = `BVX-UPG-${new Date().getUTCFullYear()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
    const { data: inv, error: invErr } = await admin
      .from('platform_invoices')
      .insert({
        tenant_id: ctx.tenantId,
        invoice_number: invNumber,
        total_minor: amountMinor,
        currency: parsed.data.currency,
        status: 'open',
      })
      .select('id, invoice_number')
      .single();
    if (invErr || !inv) return NextResponse.json({ error: 'Could not create upgrade invoice.' }, { status: 500 });

    const publicToken = crypto.randomBytes(24).toString('base64url');
    const publicTokenHash = crypto.createHash('sha256').update(publicToken).digest('hex');
    const idempotencyKey = `upg-${ctx.tenantId}-${inv.id}`;

    const { data: intent, error: intErr } = await admin
      .from('platform_payment_intents')
      .insert({
        tenant_id: ctx.tenantId,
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
        is_activation_payment: false,
        plan_id: plan.id,
        billing_interval: parsed.data.billingInterval,
      })
      .select('id, status, amount_minor, currency')
      .single();
    if (intErr || !intent) return NextResponse.json({ error: 'Could not create upgrade payment intent.' }, { status: 500 });

    await admin.from('audit_logs').insert({
      tenant_id: ctx.tenantId,
      actor_user_id: ctx.userId,
      action: 'subscription.upgrade_requested',
      target_type: 'platform_payment_intent',
      target_id: intent.id,
      metadata: { target_plan_id: plan.id, provider: providerKey, is_manual: isManual, amount_minor: amountMinor, currency: parsed.data.currency },
    });

    if (!isManual) {
      const supabase = await createClient();
      const { data: { user } } = await supabase.auth.getUser();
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
          .update({ status: 'failed', last_error_code: 'CONFIGURATION_INVALID', last_error_message: `No active ${GATEWAY_REGISTRY[providerKey].name} connection found.` })
          .eq('id', intent.id);
        return NextResponse.json(
          { error: `${GATEWAY_REGISTRY[providerKey].name} is not active yet. Choose another payment method or contact Support@BizVoxa.Top.` },
          { status: 422 }
        );
      }

      try {
        const origin = resolveSiteOrigin(request);
        const session = await createRealCheckoutSession({
          conn: conn as DecryptedConnectionRow,
          referenceId: inv.invoice_number,
          amountMinor,
          currency: parsed.data.currency,
          description: `BizVoxa ${plan.name} (${parsed.data.billingInterval}) Upgrade`,
          customerName: typeof user?.user_metadata?.full_name === 'string' ? user.user_metadata.full_name : (tenant?.name ?? 'Workspace'),
          customerEmail: user?.email,
          callbackUrl: `${origin}/payments/result/${publicToken}`,
          cancelUrl: `${origin}/settings/billing?cancelled=1&ref=${encodeURIComponent(inv.invoice_number)}`,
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
            updated_at: new Date().toISOString(),
          })
          .eq('id', intent.id);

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
            message: `Opening ${GATEWAY_REGISTRY[providerKey].name} checkout for ${plan.name} (Ref: ${inv.invoice_number})...`,
          },
          { status: 201 }
        );
      } catch (err) {
        const diag =
          err instanceof GatewayDiagnosticError
            ? err
            : new GatewayDiagnosticError('SESSION_FAILED', `Could not start ${GATEWAY_REGISTRY[providerKey].name} checkout.`, err instanceof Error ? err.message : 'Unknown error', 502, true);
        await admin
          .from('platform_payment_intents')
          .update({
            status: 'failed',
            last_error_code: diag.code,
            last_error_message: diag.adminDiagnostic.slice(0, 400),
            rejection_reason: diag.userMessage.slice(0, 300),
            updated_at: new Date().toISOString(),
          })
          .eq('id', intent.id);
        return NextResponse.json(
          { ok: false, error: diag.userMessage, errorCode: diag.code, retryable: diag.retryable, submissionRef: inv.invoice_number },
          { status: diag.httpStatus }
        );
      }
    }

    if (isManual) {
      const supabase = await createClient();
      const { data: { user } } = await supabase.auth.getUser();
      const amountLabel = `${parsed.data.currency} ${(amountMinor / 100).toFixed(2)}`;
      if (user?.email) {
        await sendLifecycleEmail(
          'payment_pending_review',
          { email: user.email, name: typeof user.user_metadata?.full_name === 'string' ? user.user_metadata.full_name : undefined },
          {
            companyName: tenant?.name,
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
              companyName: tenant?.name,
              userEmail: user?.email,
              planName: `${plan.name} (Upgrade)`,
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
        submissionRef: inv.invoice_number,
        payable,
        message: isManual
          ? `Upgrade payment submitted successfully! Reference ID: ${inv.invoice_number}. New features unlock once a BizVoxa Super Admin approves your payment.`
          : `Upgrade payment intent created (Ref: ${inv.invoice_number}) for ${plan.name}. New features unlock automatically once the gateway confirms payment.`,
      },
      { status: 201 }
    );
  } catch (err) {
    return toErrorResponse(err);
  }
}
