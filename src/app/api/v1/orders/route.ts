import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { requirePermission } from '@/lib/tenancy/context';
import { requireFeature } from '@/lib/billing/feature-access';
import { toErrorResponse } from '@/lib/auth/account';
import { createClient } from '@/lib/supabase/server';
import { createServiceClient } from '@/lib/supabase/service';
import { createTenantOrderWithCheckout } from '@/lib/commerce/order-server';
import { ALL_PAYMENT_PROVIDERS } from '@/lib/payments/registry';
import type { PaymentProvider } from '@/lib/payments/adapter';

const CreateOrderSchema = z.object({
  contactId: z.string().uuid().optional(),
  customerName: z.string().trim().min(2).max(160).optional(),
  customerPhone: z.string().trim().max(24).optional(),
  customerEmail: z.string().trim().email().max(180).optional().or(z.literal('')),
  shippingAddress: z.string().trim().max(500).optional(),
  notes: z.string().trim().max(600).optional(),
  currency: z.string().regex(/^[A-Z]{3}$/).optional(),
  discountMinor: z.number().int().min(0).optional(),
  channel: z.enum(['dashboard', 'api']).default('dashboard'),
  initiatePayment: z.boolean().default(false),
  provider: z.enum(ALL_PAYMENT_PROVIDERS as [string, ...string[]]).optional(),
  connectionId: z.string().uuid().optional(),
  items: z
    .array(
      z.object({
        sku: z.string().trim().min(1).max(80),
        quantity: z.number().int().min(1).max(1000),
        clientClaimedPriceMinor: z.number().int().nonnegative().optional(),
      })
    )
    .min(1)
    .max(100),
});

export async function GET(request: NextRequest) {
  try {
    const ctx = await requirePermission('commerce:read');
    await requireFeature('commerce_catalog', ctx.tenantId);
    const supabase = await createClient();
    const statusFilter = request.nextUrl.searchParams.get('fulfillmentStatus');
    const payFilter = request.nextUrl.searchParams.get('paymentStatus');

    let query = supabase
      .from('orders')
      .select(
        'id, order_number, channel, customer_name, customer_phone_e164, customer_email, shipping_address, notes, status, payment_status, fulfillment_status, tracking_code, tracking_url, payment_intent_id, subtotal_minor, discount_minor, tax_minor, shipping_minor, total_minor, amount_payable_now_minor, amount_paid_minor, currency, created_at, updated_at, order_items(id, sku_snapshot, name_snapshot, unit_price_minor_snapshot, quantity, line_total_minor)'
      )
      .eq('tenant_id', ctx.tenantId)
      .order('created_at', { ascending: false })
      .limit(150);

    if (statusFilter && statusFilter !== 'all') query = query.eq('fulfillment_status', statusFilter);
    if (payFilter && payFilter !== 'all') query = query.eq('payment_status', payFilter);

    const { data, error } = await query;
    if (error) return NextResponse.json({ error: 'Could not load orders' }, { status: 500 });
    return NextResponse.json({ data: data ?? [] });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function POST(request: NextRequest) {
  try {
    const ctx = await requirePermission('commerce:write');
    await requireFeature('commerce_catalog', ctx.tenantId);
    const parsed = CreateOrderSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? 'Invalid order payload', issues: parsed.error.flatten().fieldErrors },
        { status: 400 }
      );
    }

    const admin = createServiceClient();
    const result = await createTenantOrderWithCheckout({
      admin,
      tenantId: ctx.tenantId,
      channel: parsed.data.channel,
      contactId: parsed.data.contactId ?? null,
      customerName: parsed.data.customerName ?? null,
      customerPhoneE164: parsed.data.customerPhone ?? null,
      customerEmail: parsed.data.customerEmail || null,
      shippingAddress: parsed.data.shippingAddress ?? null,
      notes: parsed.data.notes ?? null,
      currency: parsed.data.currency,
      discountMinor: parsed.data.discountMinor,
      items: parsed.data.items,
      initiatePayment: parsed.data.initiatePayment,
      provider: (parsed.data.provider as PaymentProvider | undefined) ?? null,
      connectionId: parsed.data.connectionId ?? null,
      requestOrigin: request.headers.get('origin'),
      actorUserId: ctx.userId,
    });

    if (!result.ok) {
      return NextResponse.json(
        { error: result.error, issues: result.issues, updatedSubtotalMinor: result.updatedSubtotalMinor, items: result.items },
        { status: result.httpStatus }
      );
    }

    return NextResponse.json({ data: result.order, checkout: result.checkout }, { status: 201 });
  } catch (err) {
    return toErrorResponse(err);
  }
}
