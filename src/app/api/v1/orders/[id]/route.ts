import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { requirePermission } from '@/lib/tenancy/context';
import { requireFeature } from '@/lib/billing/feature-access';
import { toErrorResponse } from '@/lib/auth/account';
import { createServiceClient } from '@/lib/supabase/service';
import { buildSiteUrl } from '@/lib/config/site-url';
import { formatMinorAmount, getGlobalCurrencyConfig } from '@/lib/currency/global';
import {
  FulfillmentStatusSchema,
  canTransitionFulfillment,
  sanitizeSafeMediaOrLinkUrl,
  type FulfillmentStatus,
} from '@/lib/commerce/store-config';
import { createTenantCheckoutForPurpose, releaseOrderInventorySafe } from '@/lib/commerce/order-server';
import { sendOrderNotifications } from '@/lib/commerce/order-notifications';
import { ALL_PAYMENT_PROVIDERS } from '@/lib/payments/registry';
import type { PaymentProvider } from '@/lib/payments/adapter';

const PatchOrderSchema = z.object({
  fulfillmentStatus: FulfillmentStatusSchema.optional(),
  trackingCode: z.string().trim().max(120).nullable().optional(),
  trackingUrl: z.string().trim().max(500).nullable().optional(),
  customerName: z.string().trim().min(2).max(160).optional(),
  customerPhone: z.string().trim().max(24).nullable().optional(),
  customerEmail: z.string().trim().email().max(180).nullable().optional().or(z.literal('')),
  shippingAddress: z.string().trim().max(500).nullable().optional(),
  notes: z.string().trim().max(1000).nullable().optional(),
  notifyCustomer: z.boolean().default(true),
  generatePaymentLink: z.boolean().default(false),
  markOfflinePaid: z.boolean().default(false),
  offlineAmountMinor: z.number().int().positive().optional(),
  offlineRefNote: z.string().trim().max(400).optional(),
  provider: z.enum(ALL_PAYMENT_PROVIDERS as [string, ...string[]]).optional(),
  connectionId: z.string().uuid().optional(),
});

export async function GET(
  _request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const ctx = await requirePermission('commerce:read');
    await requireFeature('commerce_catalog', ctx.tenantId);
    const { id } = await context.params;
    const admin = createServiceClient();

    const [{ data: order, error }, { data: events }] = await Promise.all([
      admin
        .from('orders')
        .select(
          'id, order_number, channel, customer_name, customer_phone_e164, customer_email, shipping_address, notes, status, payment_status, fulfillment_status, tracking_code, tracking_url, payment_intent_id, subtotal_minor, discount_minor, tax_minor, shipping_minor, total_minor, amount_payable_now_minor, amount_paid_minor, currency, created_at, updated_at, order_items(id, sku_snapshot, name_snapshot, unit_price_minor_snapshot, quantity, line_total_minor)'
        )
        .eq('id', id)
        .eq('tenant_id', ctx.tenantId)
        .maybeSingle(),
      admin
        .from('order_events')
        .select('id, event_type, from_status, to_status, note, metadata, created_at')
        .eq('order_id', id)
        .eq('tenant_id', ctx.tenantId)
        .order('created_at', { ascending: false })
        .limit(50),
    ]);

    if (error || !order) return NextResponse.json({ error: 'Order not found' }, { status: 404 });
    return NextResponse.json({ data: { ...order, events: events ?? [] } });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const ctx = await requirePermission('commerce:write');
    await requireFeature('commerce_catalog', ctx.tenantId);
    const { id } = await context.params;
    const parsed = PatchOrderSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid update payload' }, { status: 400 });
    }

    const admin = createServiceClient();
    const { data: ord } = await admin
      .from('orders')
      .select('id, order_number, status, fulfillment_status, payment_status, total_minor, amount_paid_minor, currency, customer_name, customer_phone_e164, customer_email, tracking_code, tracking_url, payment_intent_id, order_items(name_snapshot, quantity)')
      .eq('id', id)
      .eq('tenant_id', ctx.tenantId)
      .maybeSingle();
    if (!ord) return NextResponse.json({ error: 'Order not found' }, { status: 404 });

    const d = parsed.data;
    const nowIso = new Date().toISOString();
    const patch: Record<string, unknown> = { updated_at: nowIso };
    let restockedCount = 0;

    if (d.fulfillmentStatus && d.fulfillmentStatus !== ord.fulfillment_status) {
      if (!canTransitionFulfillment(ord.fulfillment_status as FulfillmentStatus, d.fulfillmentStatus)) {
        return NextResponse.json(
          { error: `Invalid fulfillment transition: ${ord.fulfillment_status} → ${d.fulfillmentStatus}` },
          { status: 409 }
        );
      }
      patch.fulfillment_status = d.fulfillmentStatus;
      if (d.fulfillmentStatus === 'cancelled') {
        patch.status = 'cancelled';
        restockedCount = await releaseOrderInventorySafe(admin, ctx.tenantId, ord.id);
      } else if (d.fulfillmentStatus === 'delivered' || d.fulfillmentStatus === 'completed') {
        patch.status = 'fulfilled';
      } else if (['packed', 'shipped', 'out_for_delivery'].includes(d.fulfillmentStatus) && ord.status === 'paid') {
        patch.status = 'processing';
      }
    }

    if (d.trackingCode !== undefined) patch.tracking_code = d.trackingCode?.trim() || null;
    if (d.trackingUrl !== undefined) patch.tracking_url = sanitizeSafeMediaOrLinkUrl(d.trackingUrl, false);
    if (d.customerName !== undefined) patch.customer_name = d.customerName.trim();
    if (d.customerPhone !== undefined) patch.customer_phone_e164 = d.customerPhone?.trim() || null;
    if (d.customerEmail !== undefined) patch.customer_email = d.customerEmail ? d.customerEmail.trim().toLowerCase() : null;
    if (d.shippingAddress !== undefined) patch.shipping_address = d.shippingAddress?.trim() || null;
    if (d.notes !== undefined) patch.notes = d.notes?.trim() || null;

    if (d.markOfflinePaid) {
      await requirePermission('payments:verify_offline');
      const balanceMinor = Math.max(0, Number(ord.total_minor) - Number(ord.amount_paid_minor ?? 0));
      const amt = Math.min(balanceMinor, d.offlineAmountMinor ?? balanceMinor);
      if (amt <= 0) {
        return NextResponse.json({ error: 'This order is already fully paid.' }, { status: 409 });
      }
      const newPaid = Number(ord.amount_paid_minor ?? 0) + amt;
      const fullyPaid = newPaid >= Number(ord.total_minor);
      patch.status = 'paid';
      patch.amount_paid_minor = newPaid;
      patch.payment_status = fullyPaid ? 'paid' : 'partial';
      if (!patch.fulfillment_status && ord.fulfillment_status === 'new') {
        patch.fulfillment_status = 'confirmed';
      }
      const noteRef = d.offlineRefNote?.trim() || `Manually verified by authorized staff`;
      if (ord.payment_intent_id) {
        await admin
          .from('payment_intents')
          .update({ status: 'offline_verified', amount_paid_minor: amt, updated_at: nowIso })
          .eq('id', ord.payment_intent_id)
          .eq('tenant_id', ctx.tenantId);
        await admin
          .from('offline_payment_records')
          .update({ status: 'offline_verified', reference_note: noteRef, verified_by: ctx.userId, verified_at: nowIso })
          .eq('intent_id', ord.payment_intent_id)
          .eq('tenant_id', ctx.tenantId);
      }
      await admin.from('audit_logs').insert({
        tenant_id: ctx.tenantId,
        actor_user_id: ctx.userId,
        action: 'order.offline_payment_verified',
        target_type: 'order',
        target_id: ord.id,
        metadata: { amountMinor: amt, newPaid, noteRef },
      });
    }

    let paymentUrl: string | undefined;
    let checkoutResult: unknown = null;
    if (d.generatePaymentLink) {
      const balanceMinor = Math.max(0, Number(ord.total_minor) - Number(ord.amount_paid_minor ?? 0));
      if (balanceMinor <= 0) {
        return NextResponse.json({ error: 'This order has no remaining balance due.' }, { status: 409 });
      }
      const orderRef = ord.order_number || ord.id.slice(0, 8).toUpperCase();
      const payRes = await createTenantCheckoutForPurpose({
        admin,
        tenantId: ctx.tenantId,
        purposeType: 'order',
        purposeId: ord.id,
        amountMinor: balanceMinor,
        currency: ord.currency,
        provider: (d.provider as PaymentProvider | undefined) ?? null,
        connectionId: d.connectionId ?? null,
        customerName: ord.customer_name || `Order ${orderRef}`,
        customerEmail: ord.customer_email,
        customerPhone: ord.customer_phone_e164,
        description: `Balance for Order ${orderRef}`,
        requestOrigin: request.headers.get('origin'),
      });
      if ('error' in payRes) {
        return NextResponse.json({ error: payRes.error, code: payRes.code }, { status: payRes.httpStatus });
      }
      paymentUrl = payRes.checkoutUrl ?? payRes.publicResultUrl;
      checkoutResult = payRes;
      patch.payment_intent_id = payRes.intentId;
    }

    const { error: upErr } = await admin
      .from('orders')
      .update(patch)
      .eq('id', id)
      .eq('tenant_id', ctx.tenantId);
    if (upErr) return NextResponse.json({ error: 'Could not update order' }, { status: 500 });

    await admin.from('order_events').insert({
      order_id: id,
      tenant_id: ctx.tenantId,
      event_type: d.markOfflinePaid
        ? 'payment.offline_verified'
        : d.fulfillmentStatus === 'cancelled'
          ? 'order.cancelled'
          : 'order.updated',
      from_status: ord.fulfillment_status,
      to_status: (patch.fulfillment_status as string) ?? ord.fulfillment_status,
      actor_user_id: ctx.userId,
      note: [
        d.markOfflinePaid ? `Manual payment verified${d.offlineRefNote ? ` (${d.offlineRefNote})` : ''}` : null,
        d.fulfillmentStatus ? `Status → ${d.fulfillmentStatus}` : null,
        restockedCount > 0 ? `Restocked ${restockedCount} reserved line(s)` : null,
        d.trackingCode ? `Tracking: ${d.trackingCode}` : null,
        paymentUrl ? 'Generated payment link' : null,
      ]
        .filter(Boolean)
        .join(' · ') || 'Order details updated',
    });

    let notificationResult = null;
    if (d.notifyCustomer && (d.fulfillmentStatus || d.trackingCode || paymentUrl || d.markOfflinePaid)) {
      const [{ data: ten }, curCfg] = await Promise.all([
        admin.from('tenants').select('name').eq('id', ctx.tenantId).maybeSingle(),
        getGlobalCurrencyConfig(),
      ]);
      const itemsList = ((ord as { order_items?: Array<{ name_snapshot: string; quantity: number }> }).order_items ?? [])
        .map((it) => `${it.name_snapshot} ×${it.quantity}`)
        .join(', ');
      const ref = ord.order_number || ord.id.slice(0, 8).toUpperCase();
      const effPaymentStatus = (patch.payment_status as string | undefined) ?? ord.payment_status;
      const effPaidMinor = Number((patch.amount_paid_minor as number | undefined) ?? ord.amount_paid_minor ?? 0);
      notificationResult = await sendOrderNotifications({
        tenantId: ctx.tenantId,
        orderId: id,
        businessName: ten?.name ?? 'BizVoxa',
        event: d.fulfillmentStatus === 'cancelled' ? 'cancelled' : 'status_updated',
        orderNumber: ref,
        customerName: (patch.customer_name as string | undefined) ?? ord.customer_name ?? 'Customer',
        customerPhoneE164: (patch.customer_phone_e164 as string | null | undefined) ?? ord.customer_phone_e164,
        customerEmail: (patch.customer_email as string | null | undefined) ?? ord.customer_email,
        itemsSummary: itemsList || 'Order items',
        totalLabel: formatMinorAmount(Number(ord.total_minor), ord.currency, curCfg.currencies, { trimTrailingZeros: true }),
        paidLabel: effPaidMinor > 0 ? formatMinorAmount(effPaidMinor, ord.currency, curCfg.currencies, { trimTrailingZeros: true }) : undefined,
        paymentStatus: effPaymentStatus,
        fulfillmentStatus: (patch.fulfillment_status as string) ?? ord.fulfillment_status,
        trackingCode: (patch.tracking_code as string | null) ?? ord.tracking_code,
        trackingUrl: buildSiteUrl(`/track/${ref}`, request.headers.get('origin') ?? undefined),
        paymentUrl,
        receiptUrl:
          effPaymentStatus === 'paid' && ord.payment_intent_id
            ? buildSiteUrl(`/api/payments/receipt/${ord.payment_intent_id}`, request.headers.get('origin') ?? undefined)
            : undefined,
      });
    }

    const { data: fresh } = await admin
      .from('orders')
      .select(
        'id, order_number, channel, customer_name, customer_phone_e164, customer_email, shipping_address, notes, status, payment_status, fulfillment_status, tracking_code, tracking_url, payment_intent_id, subtotal_minor, discount_minor, tax_minor, shipping_minor, total_minor, amount_payable_now_minor, amount_paid_minor, currency, created_at, updated_at, order_items(id, sku_snapshot, name_snapshot, unit_price_minor_snapshot, quantity, line_total_minor)'
      )
      .eq('id', id)
      .eq('tenant_id', ctx.tenantId)
      .single();

    return NextResponse.json({ data: fresh, checkout: checkoutResult, notification: notificationResult });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function DELETE(
  _request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const ctx = await requirePermission('commerce:write');
    await requireFeature('commerce_catalog', ctx.tenantId);
    const { id } = await context.params;
    const admin = createServiceClient();

    const { data: ord } = await admin
      .from('orders')
      .select('id, order_number, payment_status')
      .eq('id', id)
      .eq('tenant_id', ctx.tenantId)
      .maybeSingle();
    if (!ord) return NextResponse.json({ error: 'Order not found' }, { status: 404 });
    if (ord.payment_status === 'paid' || ord.payment_status === 'partial') {
      return NextResponse.json(
        { error: 'Paid or partially paid orders cannot be deleted directly. Cancel or refund first.' },
        { status: 409 }
      );
    }

    await releaseOrderInventorySafe(admin, ctx.tenantId, ord.id);
    await admin.from('orders').delete().eq('id', id).eq('tenant_id', ctx.tenantId);
    await admin.from('audit_logs').insert({
      tenant_id: ctx.tenantId,
      actor_user_id: ctx.userId,
      action: 'commerce.order_deleted',
      target_type: 'order',
      target_id: id,
      metadata: { orderNumber: ord.order_number },
    });
    return NextResponse.json({ ok: true, id });
  } catch (err) {
    return toErrorResponse(err);
  }
}
