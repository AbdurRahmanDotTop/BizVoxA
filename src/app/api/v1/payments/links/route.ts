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
import type { PaymentProvider } from '@/lib/payments/adapter';

const CreatePaymentLinkSchema = z.object({
  purposeType: z.enum(['booking', 'order', 'invoice', 'manual']),
  purposeId: z.string().uuid().optional(),
  connectionId: z.string().uuid().optional(),
  amountMinor: z.number().int().positive(),
  currency: z.string().regex(/^[A-Z]{3}$/).default('INR'),
  provider: z.enum(ALL_PAYMENT_PROVIDERS as [string, ...string[]]),
  customerName: z.string().trim().min(2).max(120),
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
    const { data, error } = await supabase
      .from('payment_intents')
      .select('id, connection_id, purpose_type, purpose_id, amount_minor, amount_paid_minor, currency, status, provider_reference_id, expires_at, late_payment_review, created_at')
      .eq('tenant_id', ctx.tenantId)
      .order('created_at', { ascending: false })
      .limit(100);
    if (error) return NextResponse.json({ error: 'Could not load payment intents' }, { status: 500 });
    return NextResponse.json({ data: data ?? [] });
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
        { error: 'Invalid payment link request', issues: parsed.error.flatten().fieldErrors },
        { status: 400 }
      );
    }

    const providerKey = parsed.data.provider as PaymentProvider;
    const isOffline = GATEWAY_REGISTRY[providerKey].isOffline;
    const publicToken = crypto.randomBytes(24).toString('base64url');
    const publicTokenHash = crypto.createHash('sha256').update(publicToken).digest('hex');

    const admin = createServiceClient();

    // Prevent cross-tenant connection_id hijacking!
    let verifiedConnectionId: string | null = null;
    if (parsed.data.connectionId) {
      const { data: conn } = await admin
        .from('payment_provider_connections')
        .select('id')
        .eq('id', parsed.data.connectionId)
        .eq('tenant_id', ctx.tenantId)
        .eq('provider', providerKey)
        .maybeSingle();
      if (!conn) {
        return NextResponse.json({ error: 'Gateway connection not found for this workspace.' }, { status: 404 });
      }
      verifiedConnectionId = conn.id;
    }

    const { data: intent, error } = await admin
      .from('payment_intents')
      .insert({
        tenant_id: ctx.tenantId,
        connection_id: verifiedConnectionId,
        purpose_type: parsed.data.purposeType,
        purpose_id: parsed.data.purposeId ?? null,
        amount_minor: parsed.data.amountMinor,
        currency: parsed.data.currency,
        status: isOffline ? 'offline_awaiting_verification' : 'created',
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
          offlineClaimId,
          statusPagePath: `/payments/result/${publicToken}`,
          sandboxNote: isOffline
            ? 'Offline payment queued in OFFLINE_AWAITING_VERIFICATION. Authorized finance/admin verification required before marking paid.'
            : 'Connect tenant-owned sandbox/live merchant credentials in Payment Gateways to emit live gateway checkout URLs.',
        },
      },
      { status: 201 }
    );
  } catch (err) {
    return toErrorResponse(err);
  }
}
