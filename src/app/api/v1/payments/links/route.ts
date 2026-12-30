import crypto from 'node:crypto';
import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { requirePermission } from '@/lib/tenancy/context';
import { toErrorResponse } from '@/lib/auth/account';
import { createClient } from '@/lib/supabase/server';
import { createServiceClient } from '@/lib/supabase/service';
import { emitLog } from '@/lib/observability/redact-logger';

const CreatePaymentLinkSchema = z.object({
  purposeType: z.enum(['booking', 'order', 'invoice', 'manual']),
  purposeId: z.string().uuid().optional(),
  amountMinor: z.number().int().positive(),
  currency: z.string().regex(/^[A-Z]{3}$/).default('INR'),
  provider: z.enum(['razorpay', 'cashfree', 'payu']),
  customerName: z.string().trim().min(2).max(120),
  customerPhone: z.string().trim().min(7).max(24).optional(),
  idempotencyKey: z.string().trim().min(8).max(128),
  includeDynamicQr: z.boolean().default(true),
});

export async function GET() {
  try {
    const ctx = await requirePermission('payments:read');
    const supabase = await createClient();
    const { data, error } = await supabase
      .from('payment_intents')
      .select('id, purpose_type, purpose_id, amount_minor, amount_paid_minor, currency, status, provider_reference_id, expires_at, late_payment_review, created_at')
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
    const parsed = CreatePaymentLinkSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json(
        { error: 'Invalid payment link request', issues: parsed.error.flatten().fieldErrors },
        { status: 400 }
      );
    }

    const publicToken = crypto.randomBytes(24).toString('base64url');
    const publicTokenHash = crypto.createHash('sha256').update(publicToken).digest('hex');

    const admin = createServiceClient();
    const { data: intent, error } = await admin
      .from('payment_intents')
      .insert({
        tenant_id: ctx.tenantId,
        purpose_type: parsed.data.purposeType,
        purpose_id: parsed.data.purposeId ?? null,
        amount_minor: parsed.data.amountMinor,
        currency: parsed.data.currency,
        status: 'created',
        idempotency_key: parsed.data.idempotencyKey,
        public_token_hash: publicTokenHash,
      })
      .select('id, purpose_type, amount_minor, currency, status, created_at')
      .single();

    if (error) {
      if (error.code === '23505') {
        return NextResponse.json({ error: 'Duplicate idempotency_key' }, { status: 409 });
      }
      return NextResponse.json({ error: 'Could not create payment intent' }, { status: 500 });
    }

    emitLog('info', 'payment_intent_created', {
      request_id: crypto.randomUUID(),
      tenant_id: ctx.tenantId,
      meta: {
        intent_id: intent.id,
        provider: parsed.data.provider,
        currency: parsed.data.currency,
        amount_minor: parsed.data.amountMinor,
        include_qr: parsed.data.includeDynamicQr,
      },
    });

    return NextResponse.json(
      {
        data: {
          ...intent,
          provider: parsed.data.provider,
          statusPagePath: `/payments/result/${publicToken}`,
          sandboxNote:
            'Attach tenant-owned sandbox/live merchant credentials in payment_provider_connections to emit live gateway checkout URLs & dynamic QR images.',
        },
      },
      { status: 201 }
    );
  } catch (err) {
    return toErrorResponse(err);
  }
}
