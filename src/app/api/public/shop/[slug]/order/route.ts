import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { createServiceClient } from '@/lib/supabase/service';
import { normalizeToE164 } from '@/lib/crm/routing-and-export';
import { checkRateLimit, getClientIp, rateLimitResponse } from '@/lib/rate-limit';
import { createTenantOrderWithCheckout } from '@/lib/commerce/order-server';
import { sendOrderNotifications } from '@/lib/commerce/order-notifications';
import { formatMinorAmount, getGlobalCurrencyConfig } from '@/lib/currency/global';
import { parseCommerceConfig } from '@/lib/commerce/store-config';
import { ALL_PAYMENT_PROVIDERS } from '@/lib/payments/registry';
import type { PaymentProvider } from '@/lib/payments/adapter';

const PublicShopOrderSchema = z.object({
  customerName: z.string().trim().min(2, 'Full name is required').max(160),
  customerPhone: z.string().trim().min(7, 'Phone number is required').max(24),
  customerEmail: z.string().trim().email('Please enter a valid email address').max(160).optional().or(z.literal('')),
  shippingAddress: z.string().trim().max(500).optional(),
  notes: z.string().trim().max(600).optional(),
  channel: z.enum(['store_url', 'qr_code']).default('store_url'),
  paymentModeChoice: z.enum(['gateway', 'pay_later']).default('gateway'),
  connectionId: z.string().uuid().optional(),
  provider: z.enum(ALL_PAYMENT_PROVIDERS as [string, ...string[]]).optional(),
  offlineReferenceNote: z.string().trim().max(400).optional(),
  items: z
    .array(
      z.object({
        sku: z.string().trim().min(1).max(80),
        quantity: z.number().int().min(1).max(100),
        clientClaimedPriceMinor: z.number().int().nonnegative().optional(),
      })
    )
    .min(1)
    .max(50),
});

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ slug: string }> }
) {
  const { slug } = await context.params;
  const ip = getClientIp(request);
  const rl = checkRateLimit(`pub-shop-ord:${slug}:${ip}`, { limit: 15, windowMs: 60_000 });
  if (!rl.success) return rateLimitResponse(rl);

  const parsed = PublicShopOrderSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? 'Invalid order request', issues: parsed.error.flatten().fieldErrors },
      { status: 400 }
    );
  }

  const admin = createServiceClient();
  const { data: tenant } = await admin
    .from('tenants')
    .select('id, name, slug, status')
    .eq('slug', slug)
    .in('status', ['active', 'trialing'])
    .maybeSingle();

  if (!tenant) {
    return NextResponse.json({ error: 'Storefront not found.' }, { status: 404 });
  }

  const { data: settings } = await admin
    .from('tenant_settings')
    .select('commerce_config')
    .eq('tenant_id', tenant.id)
    .maybeSingle();
  const cfg = parseCommerceConfig(settings?.commerce_config);
  const wantsPayLater = parsed.data.paymentModeChoice === 'pay_later' && cfg.allowPayLater;
  const phoneE164 = normalizeToE164(parsed.data.customerPhone, 'IN') ?? parsed.data.customerPhone;

  const result = await createTenantOrderWithCheckout({
    admin,
    tenantId: tenant.id,
    channel: parsed.data.channel,
    customerName: parsed.data.customerName,
    customerPhoneE164: phoneE164,
    customerEmail: parsed.data.customerEmail || null,
    shippingAddress: parsed.data.shippingAddress ?? null,
    notes: parsed.data.notes ?? null,
    items: parsed.data.items,
    initiatePayment: !wantsPayLater,
    connectionId: parsed.data.connectionId ?? null,
    provider: (parsed.data.provider as PaymentProvider | undefined) ?? null,
    offlineReferenceNote: parsed.data.offlineReferenceNote,
    requestOrigin: request.headers.get('origin'),
  });

  if (!result.ok) {
    return NextResponse.json(
      { error: result.error, issues: result.issues, updatedSubtotalMinor: result.updatedSubtotalMinor, items: result.items },
      { status: result.httpStatus }
    );
  }

  // Send immediate branded confirmation (non-fatal)
  try {
    const curCfg = await getGlobalCurrencyConfig();
    const fmt = (m: number, c: string) =>
      formatMinorAmount(m, c, curCfg.currencies, { trimTrailingZeros: true });
    await sendOrderNotifications({
      tenantId: tenant.id,
      orderId: result.order.id,
      businessName: tenant.name,
      event: 'created',
      orderNumber: result.order.order_number ?? result.order.id.slice(0, 8).toUpperCase(),
      customerName: parsed.data.customerName,
      customerPhoneE164: phoneE164,
      customerEmail: parsed.data.customerEmail || null,
      itemsSummary: result.order.items.map((i) => `${i.name} ×${i.quantity}`).join(', '),
      totalLabel: fmt(Number(result.order.total_minor), result.order.currency),
      paidLabel:
        Number(result.order.amount_payable_now_minor) > 0 &&
        Number(result.order.amount_payable_now_minor) < Number(result.order.total_minor)
          ? fmt(Number(result.order.amount_payable_now_minor), result.order.currency)
          : undefined,
      paymentStatus: wantsPayLater
        ? 'PAY LATER'
        : result.checkout?.checkoutMode === 'manual'
          ? 'PENDING VERIFICATION'
          : 'AWAITING PAYMENT',
      fulfillmentStatus: result.order.fulfillment_status,
      trackingUrl: result.order.tracking_url,
      paymentUrl: result.checkout?.checkoutUrl ?? undefined,
      customNote: cfg.confirmationMessage,
    });
  } catch {
    // Non-fatal
  }

  return NextResponse.json(
    { ok: true, order: result.order, checkout: result.checkout },
    { status: 201 }
  );
}
