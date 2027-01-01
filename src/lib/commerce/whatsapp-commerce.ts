/**
 * WhatsApp Catalogue, Cart, Order, Payment Link & Tracking Engine.
 * Handles BOTH:
 *   1. Native Meta WhatsApp `type: 'order'` cart messages (server-recomputed prices!)
 *   2. Conversational WhatsApp shopping commands (`SHOP`, `CATALOG`, `ORDER`, `MY ORDERS`, `TRACK ORD-...`)
 *
 * Strictly tenant-isolated per `tenantId` (mapped from `accountId`).
 * Reuses `createTenantOrderWithCheckout()` and `listSafeTenantPaymentOptions()` — ZERO duplication!
 */

import { createServiceClient } from '@/lib/supabase/service';
import { formatMinorAmount, getGlobalCurrencyConfig } from '@/lib/currency/global';
import { buildSiteUrl } from '@/lib/config/site-url';
import { createTenantOrderWithCheckout, listSafeTenantPaymentOptions } from './order-server';

const META_GRAPH_VERSION = process.env.META_GRAPH_API_VERSION ?? 'v21.0';

const SHOP_TRIGGER_RE = /\b(shop|store|catalog|catalogue|products?|menu|buy|order)\b/i;
const TRACK_ORDER_RE = /^(?:my\s+orders?|track(?:\s+order)?\s*(ord-[\w-]+)?|order\s+status\s*(ord-[\w-]+)?)$/i;
const HINDI_SHOP_TRIGGERS = ['ऑर्डर', 'खरीद', 'सामान', 'प्रोडक्ट', 'दुकान'];
const CANCEL_RE = /^(cancel|stop|exit|quit|abort|रद्द)$/i;

export function isCommerceTrigger(text: string, interactiveReplyId?: string | null, isMetaOrder = false): boolean {
  if (isMetaOrder) return true;
  if (interactiveReplyId && interactiveReplyId.startsWith('bvx_sh:')) return true;
  const trimmed = text.trim();
  if (TRACK_ORDER_RE.test(trimmed)) return true;
  if (SHOP_TRIGGER_RE.test(trimmed)) return true;
  return HINDI_SHOP_TRIGGERS.some((w) => trimmed.includes(w));
}

export function extractOrderRefFromText(text: string): string | null {
  const m = text.match(/\b(ORD-\d{4}-[A-F0-9]{4,8})\b/i);
  return m ? m[1].toUpperCase() : null;
}

export interface MetaOrderItem {
  product_retailer_id?: string;
  quantity?: number;
  item_price?: number;
  currency?: string;
}

export function parseMetaOrderPayload(raw: unknown): Array<{ sku: string; quantity: number }> {
  if (!raw || typeof raw !== 'object') return [];
  const items = (raw as { product_items?: unknown }).product_items;
  if (!Array.isArray(items)) return [];
  const out: Array<{ sku: string; quantity: number }> = [];
  for (const it of items) {
    if (!it || typeof it !== 'object') continue;
    const sku = String((it as MetaOrderItem).product_retailer_id ?? '').trim();
    const qty = Math.floor(Number((it as MetaOrderItem).quantity ?? 1));
    if (sku && qty >= 1 && qty <= 1000) out.push({ sku, quantity: qty });
  }
  return out;
}

async function sendMeta(phoneNumberId: string, accessToken: string, to: string, payload: Record<string, unknown>) {
  try {
    const res = await fetch(`https://graph.facebook.com/${META_GRAPH_VERSION}/${phoneNumberId}/messages`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${accessToken}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        to: to.replace(/^\+/, ''),
        ...payload,
      }),
      signal: AbortSignal.timeout(8_000),
    });
    return res.ok;
  } catch {
    return false;
  }
}

async function sendText(phoneNumberId: string, accessToken: string, to: string, body: string) {
  return sendMeta(phoneNumberId, accessToken, to, { type: 'text', text: { body } });
}

async function sendList(
  phoneNumberId: string,
  accessToken: string,
  to: string,
  bodyText: string,
  buttonLabel: string,
  sectionTitle: string,
  rows: Array<{ id: string; title: string; description?: string }>
) {
  return sendMeta(phoneNumberId, accessToken, to, {
    type: 'interactive',
    interactive: {
      type: 'list',
      body: { text: bodyText },
      action: {
        button: buttonLabel.slice(0, 20),
        sections: [
          {
            title: sectionTitle.slice(0, 24),
            rows: rows.slice(0, 10).map((r) => ({
              id: r.id.slice(0, 200),
              title: r.title.slice(0, 24),
              ...(r.description ? { description: r.description.slice(0, 72) } : {}),
            })),
          },
        ],
      },
    },
  });
}

async function sendButtons(
  phoneNumberId: string,
  accessToken: string,
  to: string,
  bodyText: string,
  buttons: Array<{ id: string; title: string }>
) {
  return sendMeta(phoneNumberId, accessToken, to, {
    type: 'interactive',
    interactive: {
      type: 'button',
      body: { text: bodyText },
      action: {
        buttons: buttons.slice(0, 3).map((b) => ({
          type: 'reply',
          reply: { id: b.id.slice(0, 256), title: b.title.slice(0, 20) },
        })),
      },
    },
  });
}

type CartEntry = { sku: string; name: string; quantity: number; unitPriceMinor: number; currency: string; isPhysicalDelivery: boolean };

function formatCartSummary(cart: CartEntry[], formatFn: (m: number, c: string) => string): string {
  const lines = cart.map((c) => `• ${c.name} ×${c.quantity} = ${formatFn(c.unitPriceMinor * c.quantity, c.currency)}`);
  const sub = cart.reduce((acc, c) => acc + c.unitPriceMinor * c.quantity, 0);
  const cur = cart[0]?.currency ?? 'INR';
  return `${lines.join('\n')}\n*Subtotal:* ${formatFn(sub, cur)}`;
}

async function sendOrderConfirmationOnWa(params: {
  phoneNumberId: string;
  accessToken: string;
  to: string;
  companyName: string;
  shopUrl: string;
  orderRes: Extract<Awaited<ReturnType<typeof createTenantOrderWithCheckout>>, { ok: true }>;
  formatFn: (m: number, c: string) => string;
}) {
  const { order, checkout } = params.orderRes;
  const lines = [
    `✅ *Order Placed — ${params.companyName}*`,
    ``,
    `🔖 *Order Ref:* ${order.order_number}`,
    `🛍️ *Items:* ${order.items.map((i) => `${i.name} ×${i.quantity}`).join(', ')}`,
    `💰 *Total:* ${params.formatFn(Number(order.total_minor), order.currency)}`,
  ];
  if (Number(order.amount_payable_now_minor) > 0 && Number(order.amount_payable_now_minor) < Number(order.total_minor)) {
    lines.push(`💵 *Advance Payable Now:* ${params.formatFn(Number(order.amount_payable_now_minor), order.currency)}`);
    lines.push(`⏳ *Balance Later:* ${params.formatFn(Number(order.balance_after_advance_minor), order.currency)}`);
  }
  lines.push(`📌 *Status:* ${order.fulfillment_status.toUpperCase()} (${order.payment_status})`);
  if (checkout?.checkoutUrl) {
    lines.push(``, `💳 *Pay Securely Now:* ${checkout.checkoutUrl}`);
  } else if (checkout?.offlineDetails) {
    const cfg = checkout.offlineDetails.publicConfig;
    if (cfg.vpa) lines.push(``, `📲 *Pay via UPI:* ${String(cfg.vpa)}`);
    if (cfg.accountNumber) lines.push(`🏦 *Bank:* ${String(cfg.bankName ?? '')} · A/c ${String(cfg.accountNumber)} · IFSC ${String(cfg.ifscCode ?? '')}`);
    lines.push(`After paying, share your UTR/reference with us.`);
  }
  lines.push(``, `🔎 *Track Order:* ${order.tracking_url}`);
  lines.push(`🌐 *Store:* ${params.shopUrl}`);
  await sendText(params.phoneNumberId, params.accessToken, params.to, lines.join('\n'));
}

export async function dispatchInboundToWaCommerce(input: {
  accountId: string;
  contactId: string;
  conversationId: string;
  customerPhoneE164: string;
  customerName?: string | null;
  inboundText: string;
  interactiveReplyId?: string | null;
  metaOrderItems?: Array<{ sku: string; quantity: number }>;
  phoneNumberId: string;
  accessToken: string;
}): Promise<{ consumed: boolean; step?: string; orderId?: string }> {
  try {
    const admin = createServiceClient();
    const { data: tenant } = await admin
      .from('tenants')
      .select('id, name, slug')
      .eq('legacy_account_id', input.accountId)
      .maybeSingle();

    if (!tenant?.id) return { consumed: false };
    const tenantId = tenant.id;
    const companyName = tenant.name ?? 'BizVoxa';
    const shopUrl = buildSiteUrl(`/shop/${tenant.slug}`);
    const text = input.inboundText.trim();
    const replyId = input.interactiveReplyId ?? '';

    const curConfig = await getGlobalCurrencyConfig();
    const fmt = (minor: number, cur: string) =>
      formatMinorAmount(minor, cur, curConfig.currencies, { trimTrailingZeros: true });

    // 1. Handle native Meta WhatsApp Cart / `type: 'order'` message immediately (server-recomputed!)
    if (input.metaOrderItems && input.metaOrderItems.length > 0) {
      const orderRes = await createTenantOrderWithCheckout({
        admin,
        tenantId,
        channel: 'whatsapp',
        contactId: input.contactId,
        customerName: input.customerName || 'WhatsApp Customer',
        customerPhoneE164: input.customerPhoneE164,
        items: input.metaOrderItems,
        initiatePayment: true,
      });
      if (!orderRes.ok) {
        await sendText(input.phoneNumberId, input.accessToken, input.customerPhoneE164, `⚠️ Could not process your WhatsApp cart: ${orderRes.error}\nBrowse live stock at ${shopUrl}`);
        return { consumed: true, step: 'error' };
      }
      await sendOrderConfirmationOnWa({
        phoneNumberId: input.phoneNumberId,
        accessToken: input.accessToken,
        to: input.customerPhoneE164,
        companyName,
        shopUrl,
        orderRes,
        formatFn: fmt,
      });
      return { consumed: true, step: 'completed', orderId: orderRes.order.id };
    }

    // 2. Order tracking (`MY ORDERS` or `TRACK ORD-2027-XXXXXX`)
    const explicitRef = extractOrderRefFromText(text);
    if (TRACK_ORDER_RE.test(text) || explicitRef) {
      let q = admin
        .from('orders')
        .select('id, order_number, total_minor, amount_paid_minor, currency, payment_status, fulfillment_status, tracking_code, tracking_url, created_at')
        .eq('tenant_id', tenantId);
      if (explicitRef) {
        q = q.eq('order_number', explicitRef).eq('customer_phone_e164', input.customerPhoneE164);
      } else {
        q = q.eq('customer_phone_e164', input.customerPhoneE164).order('created_at', { ascending: false }).limit(5);
      }
      const { data: rows } = await q;
      if (!rows || rows.length === 0) {
        await sendText(
          input.phoneNumberId,
          input.accessToken,
          input.customerPhoneE164,
          `No orders found for ${explicitRef ? `*${explicitRef}*` : 'your number'}.\nBrowse & order at: ${shopUrl}\nOr reply *SHOP* to order here.`
        );
        return { consumed: true, step: 'tracked' };
      }
      const summary = rows.map((r) => {
        const ref = r.order_number || r.id.slice(0, 8).toUpperCase();
        const bal = Math.max(0, Number(r.total_minor) - Number(r.amount_paid_minor ?? 0));
        return [
          `📦 *${ref}* — ${r.fulfillment_status.toUpperCase()}`,
          `Total: ${fmt(Number(r.total_minor), r.currency)} | Payment: ${r.payment_status}${bal > 0 ? ` (Bal: ${fmt(bal, r.currency)})` : ''}`,
          ...(r.tracking_code ? [`Tracking: ${r.tracking_code}`] : []),
          `Link: ${buildSiteUrl(`/track/${ref}`)}`,
        ].join('\n');
      });
      await sendText(input.phoneNumberId, input.accessToken, input.customerPhoneE164, `🛍️ *Your Recent Orders (${companyName})*\n\n${summary.join('\n\n')}`);
      return { consumed: true, step: 'tracked' };
    }

    // 3. Load active conversational shopping session
    const { data: session } = await admin
      .from('wa_commerce_sessions')
      .select('*')
      .eq('tenant_id', tenantId)
      .eq('customer_phone_e164', input.customerPhoneE164)
      .not('step', 'in', '(completed,cancelled)')
      .gt('expires_at', new Date().toISOString())
      .order('updated_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    const nowIso = new Date().toISOString();

    if (session && CANCEL_RE.test(text)) {
      await admin.from('wa_commerce_sessions').update({ step: 'cancelled', updated_at: nowIso }).eq('id', session.id);
      await sendText(input.phoneNumberId, input.accessToken, input.customerPhoneE164, 'Shopping cart cancelled. Reply *SHOP* anytime to browse again.');
      return { consumed: true, step: 'cancelled' };
    }

    // Helper: send product/service catalog list
    const sendCatalogList = async (existingSessionId?: string) => {
      const { data: variants } = await admin
        .from('product_variants')
        .select('id, sku, title, price_minor, currency, track_inventory, stock_qty, products!inner(id, name, item_type, service_duration_minutes, is_active)')
        .eq('tenant_id', tenantId)
        .eq('is_active', true)
        .limit(20);

      type VRow = {
        id: string;
        sku: string;
        title: string;
        price_minor: number;
        currency: string;
        track_inventory: boolean;
        stock_qty: number;
        products: { id: string; name: string; item_type: string; service_duration_minutes: number | null; is_active: boolean };
      };
      const avail = ((variants ?? []) as unknown as VRow[])
        .filter((v) => v.products?.is_active && (!v.track_inventory || v.stock_qty > 0))
        .slice(0, 10);

      if (avail.length === 0) {
        await sendText(input.phoneNumberId, input.accessToken, input.customerPhoneE164, `${companyName} has no products in stock right now. Check online: ${shopUrl}`);
        return { consumed: true, step: 'cancelled' };
      }

      if (existingSessionId) {
        await admin.from('wa_commerce_sessions').update({ step: 'browse', updated_at: nowIso }).eq('id', existingSessionId);
      } else {
        await admin.from('wa_commerce_sessions').insert({
          tenant_id: tenantId,
          contact_id: input.contactId,
          conversation_id: input.conversationId,
          customer_phone_e164: input.customerPhoneE164,
          customer_name: input.customerName || null,
          step: 'browse',
          cart_json: [],
          expires_at: new Date(Date.now() + 45 * 60_000).toISOString(),
        });
      }

      await sendList(
        input.phoneNumberId,
        input.accessToken,
        input.customerPhoneE164,
        `🛍️ Welcome to *${companyName}*!\nSelect a product or service below, or browse the full store:\n${shopUrl}`,
        'Browse Items',
        'Catalogue',
        avail.map((v) => {
          const display = v.title === 'Default' ? v.products.name : `${v.products.name} (${v.title})`;
          const badge =
            v.products.item_type === 'service'
              ? `${v.products.service_duration_minutes ?? 30} min`
              : v.track_inventory
                ? `${v.stock_qty} in stock`
                : 'Available';
          return {
            id: `bvx_sh:var:${v.id}`,
            title: display.slice(0, 24),
            description: `${fmt(Number(v.price_minor), v.currency)} · ${badge}`,
          };
        })
      );
      return { consumed: true, step: 'browse' };
    };

    if (!session) {
      if (!isCommerceTrigger(text, replyId, false)) return { consumed: false };
      return sendCatalogList();
    }

    const cart: CartEntry[] = Array.isArray(session.cart_json) ? (session.cart_json as CartEntry[]) : [];

    // Step: BROWSE -> item picked -> ask Qty
    if (session.step === 'browse') {
      const varId = replyId.startsWith('bvx_sh:var:') ? replyId.slice('bvx_sh:var:'.length) : '';
      if (!/^[0-9a-f-]{36}$/i.test(varId)) {
        return sendCatalogList(session.id);
      }
      const { data: v } = await admin
        .from('product_variants')
        .select('id, sku, title, price_minor, currency, track_inventory, stock_qty, products!inner(name, item_type, fulfillment_mode)')
        .eq('id', varId)
        .eq('tenant_id', tenantId)
        .eq('is_active', true)
        .maybeSingle();

      if (!v) {
        await sendText(input.phoneNumberId, input.accessToken, input.customerPhoneE164, 'Item unavailable. Please choose another item.');
        return sendCatalogList(session.id);
      }
      const prod = (v as unknown as { products: { name: string } }).products;
      const label = v.title === 'Default' ? prod.name : `${prod.name} (${v.title})`;
      await admin.from('wa_commerce_sessions').update({ selected_variant_id: v.id, step: 'qty', updated_at: nowIso }).eq('id', session.id);
      await sendButtons(
        input.phoneNumberId,
        input.accessToken,
        input.customerPhoneE164,
        `*${label}*\nPrice: ${fmt(Number(v.price_minor), v.currency)}\n\nHow many would you like? (Tap a button or type a number 1–20)`,
        [
          { id: 'bvx_sh:qty:1', title: '1' },
          { id: 'bvx_sh:qty:2', title: '2' },
          { id: 'bvx_sh:qty:3', title: '3' },
        ]
      );
      return { consumed: true, step: 'qty' };
    }

    // Step: QTY -> add to cart -> review
    if (session.step === 'qty') {
      const rawQty = replyId.startsWith('bvx_sh:qty:') ? replyId.slice('bvx_sh:qty:'.length) : text;
      const qty = Math.floor(Number(rawQty));
      if (!Number.isFinite(qty) || qty < 1 || qty > 100) {
        await sendText(input.phoneNumberId, input.accessToken, input.customerPhoneE164, 'Please reply with a valid quantity (1–100).');
        return { consumed: true, step: 'qty' };
      }

      const { data: v } = await admin
        .from('product_variants')
        .select('id, sku, title, price_minor, currency, track_inventory, stock_qty, products!inner(name, item_type, fulfillment_mode)')
        .eq('id', session.selected_variant_id)
        .eq('tenant_id', tenantId)
        .maybeSingle();

      if (!v) return sendCatalogList(session.id);
      if (v.track_inventory && v.stock_qty < qty) {
        await sendText(input.phoneNumberId, input.accessToken, input.customerPhoneE164, `Only ${v.stock_qty} available in stock. Please enter a smaller quantity.`);
        return { consumed: true, step: 'qty' };
      }
      const prod = (v as unknown as { products: { name: string; item_type: string; fulfillment_mode: string } }).products;
      const label = v.title === 'Default' ? prod.name : `${prod.name} (${v.title})`;
      const existing = cart.find((c) => c.sku === v.sku);
      if (existing) existing.quantity += qty;
      else {
        cart.push({
          sku: v.sku,
          name: label,
          quantity: qty,
          unitPriceMinor: Number(v.price_minor),
          currency: v.currency,
          isPhysicalDelivery: prod.item_type === 'physical' && prod.fulfillment_mode === 'delivery',
        });
      }

      await admin.from('wa_commerce_sessions').update({ cart_json: cart, step: 'cart_review', updated_at: nowIso }).eq('id', session.id);
      await sendButtons(
        input.phoneNumberId,
        input.accessToken,
        input.customerPhoneE164,
        `🛒 *Your Cart*\n${formatCartSummary(cart, fmt)}\n\nReady to place your order?`,
        [
          { id: 'bvx_sh:checkout', title: 'Checkout Now' },
          { id: 'bvx_sh:more', title: 'Add More Items' },
          { id: 'bvx_sh:cancel', title: 'Cancel' },
        ]
      );
      return { consumed: true, step: 'cart_review' };
    }

    // Step: CART_REVIEW -> Checkout / Add more / Cancel
    if (session.step === 'cart_review') {
      if (replyId === 'bvx_sh:cancel') {
        await admin.from('wa_commerce_sessions').update({ step: 'cancelled', updated_at: nowIso }).eq('id', session.id);
        await sendText(input.phoneNumberId, input.accessToken, input.customerPhoneE164, 'Cart cleared. Reply *SHOP* anytime.');
        return { consumed: true, step: 'cancelled' };
      }
      if (replyId === 'bvx_sh:more') {
        return sendCatalogList(session.id);
      }
      const needsAddress = cart.some((c) => c.isPhysicalDelivery);
      if (needsAddress && !session.shipping_address) {
        await admin.from('wa_commerce_sessions').update({ step: 'address', updated_at: nowIso }).eq('id', session.id);
        await sendText(input.phoneNumberId, input.accessToken, input.customerPhoneE164, '📍 Please reply with your *delivery address* (with city & pincode).');
        return { consumed: true, step: 'address' };
      }
      // Otherwise finalize order & send payment link
      const payOpts = await listSafeTenantPaymentOptions(admin, tenantId);
      const orderRes = await createTenantOrderWithCheckout({
        admin,
        tenantId,
        channel: 'whatsapp',
        contactId: input.contactId,
        customerName: session.customer_name || input.customerName || 'WhatsApp Customer',
        customerPhoneE164: input.customerPhoneE164,
        shippingAddress: session.shipping_address || null,
        items: cart.map((c) => ({ sku: c.sku, quantity: c.quantity })),
        initiatePayment: payOpts.length > 0,
        connectionId: payOpts[0]?.connectionId ?? null,
      });
      if (!orderRes.ok) {
        await sendText(input.phoneNumberId, input.accessToken, input.customerPhoneE164, `⚠️ ${orderRes.error}`);
        return { consumed: true, step: 'cart_review' };
      }
      await admin.from('wa_commerce_sessions').update({ order_id: orderRes.order.id, step: 'completed', updated_at: nowIso }).eq('id', session.id);
      await sendOrderConfirmationOnWa({
        phoneNumberId: input.phoneNumberId,
        accessToken: input.accessToken,
        to: input.customerPhoneE164,
        companyName,
        shopUrl,
        orderRes,
        formatFn: fmt,
      });
      return { consumed: true, step: 'completed', orderId: orderRes.order.id };
    }

    // Step: ADDRESS -> finalize order & send payment link
    if (session.step === 'address') {
      if (text.length < 5) {
        await sendText(input.phoneNumberId, input.accessToken, input.customerPhoneE164, 'Please enter a valid delivery address (at least 5 characters).');
        return { consumed: true, step: 'address' };
      }
      const payOpts = await listSafeTenantPaymentOptions(admin, tenantId);
      const orderRes = await createTenantOrderWithCheckout({
        admin,
        tenantId,
        channel: 'whatsapp',
        contactId: input.contactId,
        customerName: session.customer_name || input.customerName || 'WhatsApp Customer',
        customerPhoneE164: input.customerPhoneE164,
        shippingAddress: text.slice(0, 500),
        items: cart.map((c) => ({ sku: c.sku, quantity: c.quantity })),
        initiatePayment: payOpts.length > 0,
        connectionId: payOpts[0]?.connectionId ?? null,
      });
      if (!orderRes.ok) {
        await sendText(input.phoneNumberId, input.accessToken, input.customerPhoneE164, `⚠️ ${orderRes.error}`);
        return { consumed: true, step: 'cart_review' };
      }
      await admin.from('wa_commerce_sessions').update({
        shipping_address: text.slice(0, 500),
        order_id: orderRes.order.id,
        step: 'completed',
        updated_at: nowIso,
      }).eq('id', session.id);
      await sendOrderConfirmationOnWa({
        phoneNumberId: input.phoneNumberId,
        accessToken: input.accessToken,
        to: input.customerPhoneE164,
        companyName,
        shopUrl,
        orderRes,
        formatFn: fmt,
      });
      return { consumed: true, step: 'completed', orderId: orderRes.order.id };
    }

    return { consumed: false };
  } catch (err) {
    console.error('[wa-commerce] dispatcher error:', err);
    return { consumed: false };
  }
}
