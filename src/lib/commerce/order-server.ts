/**
 * Shared Tenant Commerce, Order Creation, Atomic Inventory Reservation &
 * Tenant-Scoped Checkout Helper.
 *
 * Reused identically by:
 * - `POST /api/v1/orders` (Dashboard / API)
 * - `POST /api/public/shop/[slug]/order` (Public Storefront & QR Code)
 * - `src/lib/commerce/whatsapp-commerce.ts` (WhatsApp Catalogue & Meta Cart)
 * - `src/lib/booking/whatsapp-chat-booking.ts` (Direct Payment Links for Bookings!)
 *
 * Security invariants:
 * - Prices, taxes, shipping & advance/deposit payable amounts are ALWAYS recomputed
 *   server-side from live DB rows (never trusting client/WhatsApp prices).
 * - Inventory is reserved atomically via `reserve_order_inventory()` RPC (`service_role`).
 * - Payment intents are STRICTLY linked to `tenantId`'s own active gateway connection —
 *   never falling back to Platform (System A) gateways or another tenant's credentials.
 */

import crypto from 'node:crypto';
import { createServiceClient } from '@/lib/supabase/service';
import { recomputeOrderFromCatalog } from './orders-and-calling';
import {
  computeOrderTotals,
  generateOrderNumber,
  generatePublicOrderToken,
  parseCommerceConfig,
  resolveCartPaymentPolicy,
  type CommercePaymentMode,
} from './store-config';
import {
  GatewayDiagnosticError,
  createRealCheckoutSession,
  type DecryptedConnectionRow,
} from '@/lib/payments/checkout-engine';
import { GATEWAY_REGISTRY } from '@/lib/payments/registry';
import { buildSiteUrl } from '@/lib/config/site-url';
import type { PaymentProvider } from '@/lib/payments/adapter';

export interface PublicTenantPaymentOption {
  connectionId: string;
  provider: PaymentProvider;
  label: string;
  environment: 'sandbox' | 'live';
  isOffline: boolean;
  healthStatus: string;
  publicConfig: Record<string, unknown>;
}

/** Returns ONLY non-secret public metadata for a tenant's active gateways. */
export async function listSafeTenantPaymentOptions(
  admin: ReturnType<typeof createServiceClient>,
  tenantId: string
): Promise<PublicTenantPaymentOption[]> {
  const { data } = await admin
    .from('payment_provider_connections')
    .select('id, provider, display_label, environment, is_active, health_status, public_config')
    .eq('tenant_id', tenantId)
    .eq('is_active', true)
    .order('created_at', { ascending: false });

  const rank = (h: string | null) => (h === 'operational' ? 0 : h === 'connected' ? 1 : h === 'configured' ? 2 : 3);
  return (data ?? [])
    .filter((row) => row.health_status !== 'configuration_invalid' && row.health_status !== 'error')
    .sort((a, b) => rank(a.health_status) - rank(b.health_status))
    .map((row) => {
      const provider = row.provider as PaymentProvider;
      const isOffline = Boolean(GATEWAY_REGISTRY[provider]?.isOffline);
      const rawCfg = (row.public_config ?? {}) as Record<string, unknown>;
      // Expose strictly non-secret customer-facing offline payment details (UPI VPA/QR, Bank Transfer).
      const safeCfg: Record<string, unknown> = isOffline
        ? {
            vpa: rawCfg.vpa ?? null,
            payeeName: rawCfg.payeeName ?? null,
            qrStoragePath: rawCfg.qrStoragePath ?? null,
            accountHolder: rawCfg.accountHolder ?? null,
            bankName: rawCfg.bankName ?? null,
            accountNumber: rawCfg.accountNumber ?? null,
            accountMasked: rawCfg.accountMasked ?? null,
            ifscCode: rawCfg.ifscCode ?? null,
            branchName: rawCfg.branchName ?? null,
            upiId: rawCfg.upiId ?? null,
            instructions: rawCfg.instructions ?? null,
          }
        : {};
      return {
        connectionId: row.id,
        provider,
        label: row.display_label,
        environment: row.environment as 'sandbox' | 'live',
        isOffline,
        healthStatus: row.health_status ?? 'configured',
        publicConfig: safeCfg,
      };
    });
}

export interface TenantCheckoutResult {
  intentId: string;
  connectionId: string | null;
  provider: PaymentProvider;
  checkoutMode: 'redirect' | 'razorpay_modal' | 'payu_form' | 'manual' | null;
  checkoutUrl: string | null;
  publicResultUrl: string;
  gatewayPayloadMeta: Record<string, unknown> | null;
  offlineDetails: PublicTenantPaymentOption | null;
  errorMessage?: string;
}

/**
 * Initiates a real tenant-scoped `payment_intents` row + gateway checkout session
 * for an `order` OR `booking`. Reused across `/shop/[slug]`, `/book/[slug]`,
 * WhatsApp Commerce, WhatsApp Booking, and `/track/[ref]`.
 */
export async function createTenantCheckoutForPurpose(params: {
  admin: ReturnType<typeof createServiceClient>;
  tenantId: string;
  purposeType: 'order' | 'booking' | 'invoice' | 'manual';
  purposeId: string;
  amountMinor: number;
  currency: string;
  provider?: PaymentProvider | null;
  connectionId?: string | null;
  customerName: string;
  customerEmail?: string | null;
  customerPhone?: string | null;
  description: string;
  idempotencyKey?: string;
  offlineReferenceNote?: string;
  requestOrigin?: string | null;
}): Promise<TenantCheckoutResult | { error: string; code: string; httpStatus: number }> {
  const { admin, tenantId } = params;
  if (params.amountMinor <= 0) {
    return { error: 'Payable amount must be greater than zero.', code: 'INVALID_AMOUNT', httpStatus: 400 };
  }

  // Pick explicit connection OR best active tenant connection for provider (or any best active gateway).
  let conn: DecryptedConnectionRow | null = null;
  if (params.connectionId) {
    const { data } = await admin
      .from('payment_provider_connections')
      .select('id, tenant_id, provider, environment, display_label, key_id_enc, key_secret_enc, webhook_secret_enc, public_config, is_active')
      .eq('id', params.connectionId)
      .eq('tenant_id', tenantId)
      .eq('is_active', true)
      .maybeSingle();
    conn = (data as DecryptedConnectionRow | null) ?? null;
    if (!conn) {
      return { error: 'Selected payment gateway is not active for this business.', code: 'GATEWAY_NOT_FOUND', httpStatus: 404 };
    }
  } else {
    let q = admin
      .from('payment_provider_connections')
      .select('id, tenant_id, provider, environment, display_label, key_id_enc, key_secret_enc, webhook_secret_enc, public_config, is_active, health_status')
      .eq('tenant_id', tenantId)
      .eq('is_active', true);
    if (params.provider) q = q.eq('provider', params.provider);
    const { data: candidates } = await q;
    const rank = (h: string | null) => (h === 'operational' ? 0 : h === 'connected' ? 1 : h === 'configured' ? 2 : 3);
    const valid = (candidates ?? []).filter((c) => c.health_status !== 'configuration_invalid' && c.health_status !== 'error');
    const best = valid.sort((a, b) => rank(a.health_status) - rank(b.health_status))[0];
    if (best) conn = best as DecryptedConnectionRow;
  }

  if (!conn) {
    return {
      error: 'No active payment gateway is configured by this business yet.',
      code: 'GATEWAY_NOT_CONNECTED',
      httpStatus: 422,
    };
  }

  const providerKey = conn.provider;
  const isOffline = Boolean(GATEWAY_REGISTRY[providerKey]?.isOffline);
  const publicToken = crypto.randomBytes(24).toString('base64url');
  const publicTokenHash = crypto.createHash('sha256').update(publicToken).digest('hex');
  const publicResultUrl = buildSiteUrl(`/payments/result/${publicToken}`, params.requestOrigin ?? undefined);
  const receiptRef = `BVX-${params.purposeType.slice(0, 3).toUpperCase()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;

  const { data: intent, error: intErr } = await admin
    .from('payment_intents')
    .insert({
      tenant_id: tenantId,
      connection_id: conn.id,
      purpose_type: params.purposeType,
      purpose_id: params.purposeId,
      amount_minor: Math.round(params.amountMinor),
      amount_paid_minor: 0,
      currency: params.currency.toUpperCase(),
      status: isOffline ? 'offline_awaiting_verification' : 'awaiting_payment',
      idempotency_key: params.idempotencyKey ?? `tpay-${params.purposeType}-${params.purposeId}-${crypto.randomBytes(3).toString('hex')}`,
      public_token_hash: publicTokenHash,
      checkout_mode: isOffline ? 'manual' : null,
      expires_at: new Date(Date.now() + 45 * 60_000).toISOString(),
    })
    .select('id')
    .single();

  if (intErr || !intent) {
    return { error: 'Could not initialize payment record.', code: 'INTENT_FAILED', httpStatus: 500 };
  }

  if (isOffline) {
    const cleanRefNote =
      params.offlineReferenceNote?.trim() || 'Awaiting customer UTR / manual verification';
    const { data: offRow, error: offErr } = await admin
      .from('offline_payment_records')
      .insert({
        intent_id: intent.id,
        tenant_id: tenantId,
        method: providerKey,
        claimed_amount_minor: Math.round(params.amountMinor),
        currency: params.currency.toUpperCase(),
        reference_note: cleanRefNote.slice(0, 400),
        status: 'offline_awaiting_verification',
      })
      .select('id')
      .maybeSingle();
    if (offErr) {
      console.error('[order-server] offline_payment_records insert error:', offErr.message);
    }
    const rawCfg = (conn.public_config ?? {}) as Record<string, unknown>;
    return {
      intentId: intent.id,
      connectionId: conn.id,
      provider: providerKey,
      checkoutMode: 'manual',
      checkoutUrl: null,
      publicResultUrl,
      gatewayPayloadMeta: offRow?.id ? { offlineClaimId: offRow.id } : null,
      offlineDetails: {
        connectionId: conn.id,
        provider: providerKey,
        label: conn.display_label,
        environment: conn.environment,
        isOffline: true,
        healthStatus: 'operational',
        publicConfig: rawCfg,
      },
    };
  }

  try {
    const session = await createRealCheckoutSession({
      conn,
      referenceId: receiptRef,
      amountMinor: Math.round(params.amountMinor),
      currency: params.currency.toUpperCase(),
      description: params.description.slice(0, 140),
      customerName: params.customerName,
      customerEmail: params.customerEmail?.trim() || undefined,
      customerPhone: params.customerPhone?.trim() || undefined,
      callbackUrl: publicResultUrl,
      cancelUrl: publicResultUrl,
      idempotencyKey: params.idempotencyKey ?? `tpay-${params.purposeType}-${params.purposeId}-${intent.id}`,
    });

    await admin
      .from('payment_intents')
      .update({
        provider_reference_id: session.providerReferenceId,
        checkout_url: session.checkoutUrl,
        checkout_mode: session.checkoutMode,
        gateway_payload_meta: session.gatewayPayloadMeta,
        expires_at: session.expiresAtIso,
        updated_at: new Date().toISOString(),
      })
      .eq('id', intent.id)
      .eq('tenant_id', tenantId);

    if (session.checkoutUrl) {
      await admin.from('payment_links').insert({
        intent_id: intent.id,
        tenant_id: tenantId,
        provider_link_id: session.providerReferenceId,
        short_url: session.checkoutUrl,
        expires_at: session.expiresAtIso,
      });
    }

    return {
      intentId: intent.id,
      connectionId: conn.id,
      provider: providerKey,
      checkoutMode: session.checkoutMode,
      checkoutUrl: session.checkoutUrl,
      publicResultUrl,
      gatewayPayloadMeta: session.gatewayPayloadMeta,
      offlineDetails: null,
    };
  } catch (err) {
    const diag = err instanceof GatewayDiagnosticError ? err : null;
    await admin
      .from('payment_intents')
      .update({
        status: 'failed',
        last_error_code: diag?.code ?? 'SESSION_FAILED',
        last_error_message: diag?.adminDiagnostic ?? (err instanceof Error ? err.message : 'Checkout error'),
        updated_at: new Date().toISOString(),
      })
      .eq('id', intent.id)
      .eq('tenant_id', tenantId);
    return {
      error: diag?.userMessage ?? 'Could not initiate payment checkout right now.',
      code: diag?.code ?? 'SESSION_FAILED',
      httpStatus: diag?.httpStatus ?? 502,
    };
  }
}

export async function syncOrderContact(input: {
  admin: ReturnType<typeof createServiceClient>;
  tenantId: string;
  name: string;
  phoneE164?: string | null;
  email?: string | null;
  channel: string;
}): Promise<string | null> {
  try {
    const { data: tenant } = await input.admin
      .from('tenants')
      .select('legacy_account_id')
      .eq('id', input.tenantId)
      .maybeSingle();
    const accountId = tenant?.legacy_account_id ?? null;
    if (!accountId) return null;

    const { data: acct } = await input.admin
      .from('accounts')
      .select('owner_user_id')
      .eq('id', accountId)
      .maybeSingle();
    if (!acct?.owner_user_id) return null;

    const phoneDigits = (input.phoneE164 ?? '').replace(/\D/g, '');
    const cleanEmail = input.email?.trim().toLowerCase() || null;
    let existingId: string | null = null;

    if (phoneDigits) {
      const { data } = await input.admin
        .from('contacts')
        .select('id')
        .eq('account_id', accountId)
        .eq('phone_normalized', phoneDigits)
        .maybeSingle();
      existingId = data?.id ?? null;
    }
    if (!existingId && cleanEmail) {
      const { data } = await input.admin
        .from('contacts')
        .select('id')
        .eq('account_id', accountId)
        .ilike('email', cleanEmail)
        .limit(1)
        .maybeSingle();
      existingId = data?.id ?? null;
    }

    if (existingId) {
      await input.admin
        .from('contacts')
        .update({
          name: input.name.trim().slice(0, 160),
          ...(cleanEmail ? { email: cleanEmail } : {}),
        })
        .eq('id', existingId)
        .eq('account_id', accountId);
    } else if (phoneDigits) {
      const { data: created } = await input.admin
        .from('contacts')
        .insert({
          account_id: accountId,
          user_id: acct.owner_user_id,
          name: input.name.trim().slice(0, 160),
          phone: input.phoneE164 || `+${phoneDigits}`,
          email: cleanEmail,
        })
        .select('id')
        .maybeSingle();
      existingId = created?.id ?? null;
    }

    if (existingId) {
      const tagNames = ['Customer', 'Order', input.channel === 'whatsapp' ? 'WhatsApp' : input.channel === 'qr_code' ? 'QR Order' : 'Storefront'];
      for (const tName of tagNames) {
        const { data: tagRow } = await input.admin
          .from('tags')
          .select('id')
          .eq('account_id', accountId)
          .eq('name', tName)
          .maybeSingle();
        let tagId = tagRow?.id ?? null;
        if (!tagId) {
          const { data: inserted } = await input.admin
            .from('tags')
            .insert({ account_id: accountId, name: tName, color: tName === 'Order' ? '#009F88' : '#4F7DFF' })
            .select('id')
            .maybeSingle();
          tagId = inserted?.id ?? null;
        }
        if (tagId) {
          await input.admin
            .from('contact_tags')
            .upsert({ contact_id: existingId, tag_id: tagId }, { onConflict: 'contact_id,tag_id' });
        }
      }
    }
    return existingId;
  } catch {
    return null;
  }
}

export async function releaseOrderInventorySafe(
  admin: ReturnType<typeof createServiceClient>,
  tenantId: string,
  orderId: string
): Promise<number> {
  const { data } = await admin.rpc('release_order_inventory', {
    p_tenant_id: tenantId,
    p_order_id: orderId,
  });
  return typeof data === 'number' ? data : 0;
}

export interface CreateTenantOrderParams {
  admin: ReturnType<typeof createServiceClient>;
  tenantId: string;
  channel: 'dashboard' | 'store_url' | 'qr_code' | 'whatsapp' | 'api';
  contactId?: string | null;
  customerName?: string | null;
  customerPhoneE164?: string | null;
  customerEmail?: string | null;
  shippingAddress?: string | null;
  notes?: string | null;
  currency?: string;
  discountMinor?: number;
  items: Array<{ sku: string; quantity: number; clientClaimedPriceMinor?: number }>;
  initiatePayment?: boolean;
  provider?: PaymentProvider | null;
  connectionId?: string | null;
  offlineReferenceNote?: string;
  requestOrigin?: string | null;
  actorUserId?: string | null;
}

export async function createTenantOrderWithCheckout(params: CreateTenantOrderParams) {
  const { admin, tenantId } = params;
  const skus = Array.from(new Set(params.items.map((i) => i.sku.trim()).filter(Boolean)));
  if (skus.length === 0) {
    return { ok: false as const, httpStatus: 400, error: 'Cart must contain at least one item.' };
  }

  const [{ data: variants, error: varErr }, { data: settings }] = await Promise.all([
    admin
      .from('product_variants')
      .select('id, product_id, sku, title, price_minor, currency, track_inventory, stock_qty, is_active, products!inner(id, name, item_type, fulfillment_mode, payment_mode, deposit_value, is_active)')
      .eq('tenant_id', tenantId)
      .in('sku', skus),
    admin.from('tenant_settings').select('commerce_config, currency').eq('tenant_id', tenantId).maybeSingle(),
  ]);

  if (varErr) {
    return { ok: false as const, httpStatus: 500, error: 'Catalogue lookup failed.' };
  }

  const cfg = parseCommerceConfig(settings?.commerce_config);
  const currency = (params.currency ?? settings?.currency ?? variants?.[0]?.currency ?? 'INR').toUpperCase();

  type JoinedVariant = {
    id: string;
    product_id: string;
    sku: string;
    title: string;
    price_minor: number;
    currency: string;
    track_inventory: boolean;
    stock_qty: number;
    is_active: boolean;
    products: {
      id: string;
      name: string;
      item_type: string;
      fulfillment_mode: string;
      payment_mode: CommercePaymentMode;
      deposit_value: number;
      is_active: boolean;
    };
  };

  const joined = (variants ?? []) as unknown as JoinedVariant[];
  const activeJoined = joined.filter((v) => v.is_active && v.products?.is_active);
  const recomputed = recomputeOrderFromCatalog(
    params.items,
    activeJoined.map((v) => ({
      sku: v.sku,
      name: v.title === 'Default' ? v.products.name : `${v.products.name} (${v.title})`,
      unitPriceMinor: Number(v.price_minor),
      trackInventory: v.track_inventory,
      stockQty: v.stock_qty,
      isActive: v.is_active && v.products.is_active,
    }))
  );

  if (!recomputed.ok) {
    return { ok: false as const, httpStatus: 409, error: recomputed.issues[0] ?? 'Order validation failed', issues: recomputed.issues };
  }
  if (recomputed.priceChanged) {
    return {
      ok: false as const,
      httpStatus: 409,
      error: 'Catalogue price changed since cart creation. Please review and re-confirm the updated total.',
      updatedSubtotalMinor: recomputed.subtotalMinor,
      items: recomputed.items,
    };
  }

  const bySku = new Map(activeJoined.map((v) => [v.sku, v]));
  const hasPhysicalDelivery = recomputed.items.some((i) => {
    const v = bySku.get(i.sku);
    return v?.products.item_type === 'physical' && v.products.fulfillment_mode === 'delivery';
  });

  const policy = resolveCartPaymentPolicy({
    items: recomputed.items.map((i) => {
      const v = bySku.get(i.sku);
      return {
        paymentMode: v?.products.payment_mode,
        depositValue: v?.products.deposit_value,
        lineTotalMinor: i.lineTotalMinor,
      };
    }),
    config: cfg,
  });

  const totals = computeOrderTotals({
    subtotalMinor: recomputed.subtotalMinor,
    discountMinor: params.discountMinor ?? 0,
    taxBps: cfg.taxBps,
    shippingFlatMinor: cfg.shippingFlatMinor,
    hasPhysicalDelivery,
    paymentMode: policy.mode,
    depositValue: policy.depositValue,
  });

  const orderNumber = generateOrderNumber();
  const { token: trackingToken, tokenHash } = generatePublicOrderToken();
  const resolvedContactId =
    params.contactId ??
    (params.customerName && (params.customerPhoneE164 || params.customerEmail)
      ? await syncOrderContact({
          admin,
          tenantId,
          name: params.customerName,
          phoneE164: params.customerPhoneE164,
          email: params.customerEmail,
          channel: params.channel,
        })
      : null);

  const initialStatus = totals.amountPayableNowMinor === 0 || policy.mode === 'pay_later' ? 'draft' : 'pending_payment';
  const { data: order, error: ordErr } = await admin
    .from('orders')
    .insert({
      tenant_id: tenantId,
      contact_id: resolvedContactId,
      order_number: orderNumber,
      channel: params.channel,
      customer_name: params.customerName?.trim() || null,
      customer_phone_e164: params.customerPhoneE164?.trim() || null,
      customer_email: params.customerEmail?.trim().toLowerCase() || null,
      shipping_address: params.shippingAddress?.trim() || null,
      notes: params.notes?.trim() || null,
      status: initialStatus,
      subtotal_minor: totals.subtotalMinor,
      discount_minor: totals.discountMinor,
      tax_minor: totals.taxMinor,
      shipping_minor: totals.shippingMinor,
      total_minor: totals.totalMinor,
      amount_payable_now_minor: totals.amountPayableNowMinor,
      amount_paid_minor: 0,
      payment_status: 'unpaid',
      fulfillment_status: 'new',
      public_token_hash: tokenHash,
      currency,
    })
    .select('id, order_number, status, payment_status, fulfillment_status, subtotal_minor, discount_minor, tax_minor, shipping_minor, total_minor, amount_payable_now_minor, amount_paid_minor, currency, created_at')
    .single();

  if (ordErr || !order) {
    return { ok: false as const, httpStatus: 500, error: 'Could not create order.' };
  }

  // Atomically reserve inventory for EVERY line; roll back cleanly if any variant sells out in a race!
  for (const item of recomputed.items) {
    const v = bySku.get(item.sku)!;
    const { data: okReserve, error: resErr } = await admin.rpc('reserve_order_inventory', {
      p_tenant_id: tenantId,
      p_order_id: order.id,
      p_variant_id: v.id,
      p_qty: item.quantity,
      p_ttl_minutes: cfg.inventoryHoldMinutes,
    });
    if (resErr || !okReserve) {
      await releaseOrderInventorySafe(admin, tenantId, order.id);
      await admin.from('orders').delete().eq('id', order.id).eq('tenant_id', tenantId);
      return {
        ok: false as const,
        httpStatus: 409,
        error: `Insufficient stock for ${item.name} (${item.sku}). Please adjust quantity and retry.`,
      };
    }
  }

  const { error: itemsErr } = await admin.from('order_items').insert(
    recomputed.items.map((item) => ({
      order_id: order.id,
      variant_id: bySku.get(item.sku)?.id ?? null,
      sku_snapshot: item.sku,
      name_snapshot: item.name,
      unit_price_minor_snapshot: item.unitPriceMinor,
      quantity: item.quantity,
      line_total_minor: item.lineTotalMinor,
    }))
  );
  if (itemsErr) {
    await releaseOrderInventorySafe(admin, tenantId, order.id);
    await admin.from('orders').delete().eq('id', order.id).eq('tenant_id', tenantId);
    return { ok: false as const, httpStatus: 500, error: 'Could not save order items.' };
  }

  await admin.from('order_events').insert({
    order_id: order.id,
    tenant_id: tenantId,
    event_type: 'order.created',
    to_status: initialStatus,
    actor_user_id: params.actorUserId ?? null,
    note: `Order created via ${params.channel}${policy.mode === 'deposit_fixed' || policy.mode === 'deposit_percent' ? ' (advance payment configured)' : ''}`,
    metadata: { channel: params.channel, paymentMode: policy.mode, itemCount: recomputed.items.length },
  });

  let checkout: TenantCheckoutResult | null = null;
  if (params.initiatePayment && totals.amountPayableNowMinor > 0 && policy.mode !== 'pay_later') {
    const payRes = await createTenantCheckoutForPurpose({
      admin,
      tenantId,
      purposeType: 'order',
      purposeId: order.id,
      amountMinor: totals.amountPayableNowMinor,
      currency,
      provider: params.provider,
      connectionId: params.connectionId,
      customerName: params.customerName?.trim() || `Order ${orderNumber}`,
      customerEmail: params.customerEmail,
      customerPhone: params.customerPhoneE164,
      description: `Order ${orderNumber} (${recomputed.items.length} item${recomputed.items.length > 1 ? 's' : ''})`,
      offlineReferenceNote: params.offlineReferenceNote,
      requestOrigin: params.requestOrigin,
    });
    if ('error' in payRes) {
      // Keep the order created so customer can retry or tenant can collect payment later,
      // while surfacing honest gateway diagnostic!
      await admin.from('order_events').insert({
        order_id: order.id,
        tenant_id: tenantId,
        event_type: 'payment.init_failed',
        note: payRes.error,
        metadata: { code: payRes.code },
      });
    } else {
      checkout = payRes;
      await admin
        .from('orders')
        .update({
          payment_intent_id: payRes.intentId,
          payment_status: payRes.checkoutMode === 'manual' ? 'pending_verification' : 'unpaid',
        })
        .eq('id', order.id)
        .eq('tenant_id', tenantId);
    }
  }

  return {
    ok: true as const,
    order: {
      ...order,
      items: recomputed.items,
      payment_mode: policy.mode,
      tracking_token: trackingToken,
      tracking_url: buildSiteUrl(`/track/${orderNumber}`, params.requestOrigin ?? undefined),
      balance_after_advance_minor: totals.balanceAfterAdvanceMinor,
    },
    checkout,
  };
}
