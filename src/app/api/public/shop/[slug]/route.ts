import { NextResponse, type NextRequest } from 'next/server';
import { createServiceClient } from '@/lib/supabase/service';
import { parseCommerceConfig } from '@/lib/commerce/store-config';
import { listSafeTenantPaymentOptions } from '@/lib/commerce/order-server';
import { buildSiteUrl } from '@/lib/config/site-url';

/**
 * Public Zero-Login Tenant Storefront API (`GET /api/public/shop/[slug]`).
 * Returns ONLY active catalogue products/services, active booking services,
 * safe storefront settings, and non-secret public payment options.
 */
export async function GET(
  request: NextRequest,
  context: { params: Promise<{ slug: string }> }
) {
  const { slug } = await context.params;
  const admin = createServiceClient();

  const { data: tenant } = await admin
    .from('tenants')
    .select('id, name, slug, status')
    .eq('slug', slug)
    .in('status', ['active', 'trialing'])
    .maybeSingle();

  if (!tenant) {
    return NextResponse.json({ found: false, error: 'Storefront not found.' }, { status: 404 });
  }

  const [productsRes, bookingServicesRes, settingsRes, waRes, paymentOptions] = await Promise.all([
    admin
      .from('products')
      .select(
        'id, name, description, item_type, category, fulfillment_mode, image_url, gallery_urls, service_duration_minutes, booking_service_id, payment_mode, deposit_value, is_featured, sort_order, product_variants(id, sku, title, price_minor, compare_at_price_minor, currency, track_inventory, stock_qty, is_active, image_url)'
      )
      .eq('tenant_id', tenant.id)
      .eq('is_active', true)
      .order('is_featured', { ascending: false })
      .order('sort_order', { ascending: true })
      .order('created_at', { ascending: false }),
    admin
      .from('booking_services')
      .select('id, name, description, booking_kind, meeting_type, price_minor, currency, duration_minutes, payment_mode, deposit_value')
      .eq('tenant_id', tenant.id)
      .eq('is_active', true)
      .order('created_at', { ascending: true }),
    admin
      .from('tenant_settings')
      .select('commerce_config, business_phone_e164, currency')
      .eq('tenant_id', tenant.id)
      .maybeSingle(),
    admin
      .from('wa_connections')
      .select('display_phone_number')
      .eq('tenant_id', tenant.id)
      .eq('status', 'connected')
      .limit(1)
      .maybeSingle(),
    listSafeTenantPaymentOptions(admin, tenant.id),
  ]);

  const config = parseCommerceConfig(settingsRes.data?.commerce_config);
  const whatsappNumber =
    config.whatsappNumber ||
    waRes.data?.display_phone_number ||
    settingsRes.data?.business_phone_e164 ||
    '';

  const items = (productsRes.data ?? [])
    .filter((p) => {
      if (p.item_type === 'service' && !config.allowServices) return false;
      if ((p.item_type === 'physical' || p.item_type === 'digital') && !config.allowProducts) return false;
      return true;
    })
    .map((p) => ({
      ...p,
      variants: ((p.product_variants ?? []) as Array<{ is_active?: boolean }>).filter((v) => v.is_active !== false),
    }))
    .filter((p) => p.variants.length > 0);

  const origin = request.headers.get('origin') ?? undefined;
  return NextResponse.json({
    found: true,
    tenant: {
      id: tenant.id,
      name: tenant.name,
      slug: tenant.slug,
    },
    currency: settingsRes.data?.currency ?? 'INR',
    whatsappNumber,
    bookingUrl: buildSiteUrl(`/book/${tenant.slug}`, origin),
    config,
    items,
    bookingServices: config.allowServices ? (bookingServicesRes.data ?? []) : [],
    paymentOptions,
  });
}
