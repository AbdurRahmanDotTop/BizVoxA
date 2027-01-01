import crypto from 'node:crypto';
import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { requirePermission } from '@/lib/tenancy/context';
import { requireFeature } from '@/lib/billing/feature-access';
import { toErrorResponse } from '@/lib/auth/account';
import { createClient } from '@/lib/supabase/server';
import { createServiceClient } from '@/lib/supabase/service';
import { emitLog } from '@/lib/observability/redact-logger';
import { ALL_PAYMENT_PROVIDERS, GATEWAY_REGISTRY } from '@/lib/payments/registry';
import {
  GatewayDiagnosticError,
  createRealCheckoutSession,
  type DecryptedConnectionRow,
} from '@/lib/payments/checkout-engine';
import type { PaymentProvider } from '@/lib/payments/adapter';

const CreatePaymentLinkSchema = z.object({
  purposeType: z.enum(['booking', 'order', 'invoice', 'manual']),
  purposeId: z.string().uuid().optional(),
  connectionId: z.string().uuid().optional(),
  amountMinor: z.number().int().positive(),
  currency: z.string().regex(/^[A-Z]{3}$/).default('INR'),
  provider: z.enum(ALL_PAYMENT_PROVIDERS as [string, ...string[]]),
  customerName: z.string().trim().min(2).max(120),
  customerEmail: z.string().trim().email().max(180).optional().or(z.literal('')),
  customerPhone: z.string().trim().min(7).max(24).optional(),
  offlineReferenceNote: z.string().trim().max(400).optional(),
  idempotencyKey: z.string().trim().min(8).max(128),
  includeDynamicQr: z.boolean().default(true),
});

export async function GET() {
  try {
    const ctx = await requirePermission('payments:read');
    await requireFeature('payment_links_qr', ctx.tenantId);
    const supabase = await createClient();
    const [{ data, error }, { data: conns }] = await Promise.all([
      supabase
        .from('payment_intents')
        .select('id, connection_id, purpose_type, purpose_id, amount_minor, amount_paid_minor, currency, status, provider_reference_id, checkout_url, checkout_mode, last_error_code, last_error_message, expires_at, late_payment_review, created_at')
        .eq('tenant_id', ctx.tenantId)
        .order('created_at', { ascending: false })
        .limit(100),
      supabase
        .from('payment_provider_connections')
        .select('id, provider, display_label, environment')
        .eq('tenant_id', ctx.tenantId),
    ]);
    if (error) return NextResponse.json({ error: 'Could not load payment intents' }, { status: 500 });
    const connMap = new Map((conns ?? []).map((c) => [c.id, c]));
    const enriched = (data ?? []).map((row) => {
      const c = row.connection_id ? connMap.get(row.connection_id) : null;
      return {
        ...row,
        provider: c?.provider ?? null,
        connection_label: c?.display_label ?? null,
        environment: c?.environment ?? null,
      };
    });
    return NextResponse.json({ data: enriched });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function POST(request: NextRequest) {
  try {
    const ctx = await requirePermission('payments:link');
    await requireFeature('payment_links_qr', ctx.tenantId);
    const parsed = CreatePaymentLinkSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? 'Invalid payment link request', issues: parsed.error.flatten().fieldErrors },
        { status: 400 }
      );
    }

    const providerKey = parsed.data.provider as PaymentProvider;
    const isOffline = GATEWAY_REGISTRY[providerKey].isOffline;
    const publicToken = crypto.randomBytes(24).toString('base64url');
    const publicTokenHash = crypto.createHash('sha256').update(publicToken).digest('hex');

    const admin = createServiceClient();

    // Prevent cross-tenant connection_id hijacking & auto-select tenant's active gateway when omitted.
    let verifiedConn: DecryptedConnectionRow | null = null;
    if (parsed.data.connectionId) {
      const { data: conn } = await admin
        .from('payment_provider_connections')
        .select('id, tenant_id, provider, environment, display_label, key_id_enc, key_secret_enc, webhook_secret_enc, public_config, is_active')
        .eq('id', parsed.data.connectionId)
        .eq('tenant_id', ctx.tenantId)
        .eq('provider', providerKey)
        .maybeSingle();
      if (!conn) {
        return NextResponse.json({ error: 'Gateway connection not found for this workspace.' }, { status: 404 });
      }
      if (!conn.is_active && !isOffline) {
        return NextResponse.json({ error: `Gateway "${conn.display_label}" is disabled. Enable it in My Gateways first.` }, { status: 422 });
      }
      verifiedConn = conn as DecryptedConnectionRow;
    } else {
      const { data: candidates } = await admin
        .from('payment_provider_connections')
        .select('id, tenant_id, provider, environment, display_label, key_id_enc, key_secret_enc, webhook_secret_enc, public_config, is_active, health_status')
        .eq('tenant_id', ctx.tenantId)
        .eq('provider', providerKey)
        .eq('is_active', true);

      const rank = (h: string | null) => (h === 'operational' ? 0 : h === 'connected' ? 1 : h === 'configured' ? 2 : 3);
      const best = (candidates ?? []).sort((a, b) => rank(a.health_status) - rank(b.health_status))[0];
      if (best) {
        verifiedConn = best as DecryptedConnectionRow;
      } else if (!isOffline) {
        return NextResponse.json(
          {
            error: `No active ${GATEWAY_REGISTRY[providerKey].name} account connected in your workspace. Connect and test it in the "My Gateways" tab first.`,
            code: 'GATEWAY_NOT_CONNECTED',
          },
          { status: 422 }
        );
      }
    }

    const { data: intent, error } = await admin
      .from('payment_intents')
      .insert({
        tenant_id: ctx.tenantId,
        connection_id: verifiedConn?.id ?? null,
        purpose_type: parsed.data.purposeType,
        purpose_id: parsed.data.purposeId ?? null,
        amount_minor: parsed.data.amountMinor,
        currency: parsed.data.currency,
        status: isOffline ? 'offline_awaiting_verification' : 'created',
        checkout_mode: isOffline ? 'manual' : null,
        idempotency_key: parsed.data.idempotencyKey,
        public_token_hash: publicTokenHash,
      })
      .select('id, connection_id, purpose_type, amount_minor, currency, status, created_at')
      .single();

    if (error) {
      if (error.code === '23505') {
        return NextResponse.json({ error: 'Duplicate idempotency_key' }, { status: 409 });
      }
      return NextResponse.json({ error: 'Could not create payment intent' }, { status: 500 });
    }

    let checkoutResult: {
      checkoutMode: 'redirect' | 'razorpay_modal' | 'payu_form';
      providerReferenceId: string;
      checkoutUrl: string | null;
      gatewayPayloadMeta: Record<string, unknown>;
      expiresAtIso: string;
    } | null = null;

    if (!isOffline && verifiedConn) {
      try {
        const origin = request.nextUrl.origin;
        const session = await createRealCheckoutSession({
          conn: verifiedConn,
          referenceId: intent.id.slice(0, 24),
          amountMinor: parsed.data.amountMinor,
          currency: parsed.data.currency,
          description: `Payment (${parsed.data.purposeType}) for ${parsed.data.customerName}`,
          customerName: parsed.data.customerName,
          customerEmail: parsed.data.customerEmail || undefined,
          customerPhone: parsed.data.customerPhone,
          callbackUrl: `${origin}/payments/result/${publicToken}`,
          cancelUrl: `${origin}/payments/result/${publicToken}?cancelled=1`,
          idempotencyKey: parsed.data.idempotencyKey,
        });
        checkoutResult = session;
        await admin
          .from('payment_intents')
          .update({
            provider_reference_id: session.providerReferenceId,
            checkout_url: session.checkoutUrl,
            checkout_mode: session.checkoutMode,
            gateway_payload_meta: session.gatewayPayloadMeta,
            expires_at: session.expiresAtIso,
          })
          .eq('id', intent.id);

        if (session.checkoutUrl) {
          await admin.from('payment_links').insert({
            intent_id: intent.id,
            tenant_id: ctx.tenantId,
            provider_link_id: session.providerReferenceId,
            short_url: session.checkoutUrl,
            expires_at: session.expiresAtIso,
          });
        }
      } catch (err) {
        const diag =
          err instanceof GatewayDiagnosticError
            ? err
            : new GatewayDiagnosticError(
                'SESSION_FAILED',
                `Could not start ${GATEWAY_REGISTRY[providerKey].name} checkout.`,
                err instanceof Error ? err.message : 'Unknown',
                502,
                true
              );
        await admin
          .from('payment_intents')
          .update({
            status: 'failed',
            last_error_code: diag.code,
            last_error_message: diag.adminDiagnostic.slice(0, 400),
          })
          .eq('id', intent.id);
        return NextResponse.json(
          { error: diag.userMessage, errorCode: diag.code, adminDiagnostic: diag.adminDiagnostic, retryable: diag.retryable },
          { status: diag.httpStatus }
        );
      }
    }

    let offlineClaimId: string | null = null;
    if (isOffline) {
      const { data: claim } = await admin
        .from('offline_payment_records')
        .insert({
          intent_id: intent.id,
          tenant_id: ctx.tenantId,
          method: providerKey === 'cash' ? 'cash' : providerKey === 'upi_qr' ? 'upi_qr' : 'bank_transfer',
          claimed_amount_minor: parsed.data.amountMinor,
          currency: parsed.data.currency,
          reference_note: parsed.data.offlineReferenceNote ?? `Customer: ${parsed.data.customerName}`,
          status: 'offline_awaiting_verification',
        })
        .select('id')
        .single();
      offlineClaimId = claim?.id ?? null;
    }

    // Link order -> pending_payment when created from an order
    if (parsed.data.purposeType === 'order' && parsed.data.purposeId) {
      await admin
        .from('orders')
        .update({ status: 'pending_payment', updated_at: new Date().toISOString() })
        .eq('id', parsed.data.purposeId)
        .eq('tenant_id', ctx.tenantId)
        .eq('status', 'draft');
    }

    emitLog('info', 'payment_intent_created', {
      request_id: crypto.randomUUID(),
      tenant_id: ctx.tenantId,
      meta: {
        intent_id: intent.id,
        provider: providerKey,
        is_offline: isOffline,
        currency: parsed.data.currency,
        amount_minor: parsed.data.amountMinor,
        include_qr: parsed.data.includeDynamicQr && GATEWAY_REGISTRY[providerKey].capabilities.dynamicQr,
      },
    });

    return NextResponse.json(
      {
        data: {
          ...intent,
          provider: providerKey,
          connection_label: verifiedConn?.display_label ?? null,
          offlineClaimId,
          statusPagePath: `/payments/result/${publicToken}`,
          checkoutMode: checkoutResult?.checkoutMode ?? (isOffline ? 'manual' : null),
          checkoutUrl: checkoutResult?.checkoutUrl ?? null,
          gatewayPayloadMeta: checkoutResult?.gatewayPayloadMeta ?? null,
          sandboxNote: isOffline
            ? 'Offline payment queued in OFFLINE_AWAITING_VERIFICATION. Authorized finance/admin verification required before marking paid.'
            : `Live ${GATEWAY_REGISTRY[providerKey].name} checkout created cleanly (${verifiedConn?.environment ?? 'live'}).`,
        },
      },
      { status: 201 }
    );
  } catch (err) {
    return toErrorResponse(err);
  }
}
