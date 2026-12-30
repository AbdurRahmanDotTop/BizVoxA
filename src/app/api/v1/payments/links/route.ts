import crypto from 'node:crypto';
import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { requirePermission } from '@/lib/tenancy/context';
import { toErrorResponse } from '@/lib/auth/account';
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

export async function POST(request: NextRequest) {
  try {
    const ctx = await requirePermission('payments:link');
    const parsed = CreatePaymentLinkSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json({ error: 'Invalid payment link request', issues: parsed.error.flatten().fieldErrors }, { status: 400 });
    }

    const intentId = crypto.randomUUID();
    const requestId = crypto.randomUUID();
    emitLog('info', 'payment_intent_validated', {
      request_id: requestId,
      tenant_id: ctx.tenantId,
      meta: {
        provider: parsed.data.provider,
        currency: parsed.data.currency,
        amount_minor: parsed.data.amountMinor,
        include_qr: parsed.data.includeDynamicQr,
      },
    });

    return NextResponse.json(
      {
        data: {
          intentId,
          status: 'created',
          provider: parsed.data.provider,
          amountMinor: parsed.data.amountMinor,
          currency: parsed.data.currency,
          note: 'Connect tenant-owned sandbox/live merchant credentials in payment_provider_connections to emit live gateway URL & QR image.',
        },
      },
      { status: 201 }
    );
  } catch (err) {
    return toErrorResponse(err);
  }
}
