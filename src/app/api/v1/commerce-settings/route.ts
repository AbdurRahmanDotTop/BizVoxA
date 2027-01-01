import { NextResponse, type NextRequest } from 'next/server';
import { requirePermission } from '@/lib/tenancy/context';
import { requireFeature } from '@/lib/billing/feature-access';
import { toErrorResponse } from '@/lib/auth/account';
import { createServiceClient } from '@/lib/supabase/service';
import { buildSiteUrl } from '@/lib/config/site-url';
import { CommerceConfigSchema, parseCommerceConfig } from '@/lib/commerce/store-config';
import { listSafeTenantPaymentOptions } from '@/lib/commerce/order-server';

export async function GET(request: NextRequest) {
  try {
    const ctx = await requirePermission('commerce:read');
    await requireFeature('commerce_catalog', ctx.tenantId);
    const admin = createServiceClient();

    const [{ data: tenant }, { data: settings }, { data: waConn }, paymentOptions, { data: bookingServices }] = await Promise.all([
      admin.from('tenants').select('id, name, slug').eq('id', ctx.tenantId).maybeSingle(),
      admin.from('tenant_settings').select('commerce_config, business_phone_e164, currency').eq('tenant_id', ctx.tenantId).maybeSingle(),
      admin.from('wa_connections').select('display_phone_number').eq('tenant_id', ctx.tenantId).eq('status', 'connected').limit(1).maybeSingle(),
      listSafeTenantPaymentOptions(admin, ctx.tenantId),
      admin.from('booking_services').select('id, name, booking_kind, price_minor, currency, duration_minutes').eq('tenant_id', ctx.tenantId).eq('is_active', true).order('name'),
    ]);

    const config = parseCommerceConfig(settings?.commerce_config);
    const origin = request.headers.get('origin') ?? undefined;
    const slug = tenant?.slug ?? '';
    const whatsappNumber = config.whatsappNumber || waConn?.display_phone_number || settings?.business_phone_e164 || '';

    return NextResponse.json({
      tenantId: ctx.tenantId,
      tenantName: tenant?.name ?? 'Workspace',
      slug,
      shopUrl: slug ? buildSiteUrl(`/shop/${slug}`, origin) : '',
      bookingUrl: slug ? buildSiteUrl(`/book/${slug}`, origin) : '',
      currency: settings?.currency ?? 'INR',
      whatsappNumber,
      config,
      paymentOptions,
      bookingServices: bookingServices ?? [],
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function PUT(request: NextRequest) {
  try {
    const ctx = await requirePermission('commerce:write');
    await requireFeature('commerce_catalog', ctx.tenantId);
    const parsed = CommerceConfigSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? 'Invalid store settings' },
        { status: 400 }
      );
    }

    const admin = createServiceClient();
    const { data: existing } = await admin
      .from('tenant_settings')
      .select('tenant_id')
      .eq('tenant_id', ctx.tenantId)
      .maybeSingle();

    if (existing) {
      const { error } = await admin
        .from('tenant_settings')
        .update({ commerce_config: parsed.data, updated_at: new Date().toISOString() })
        .eq('tenant_id', ctx.tenantId);
      if (error) return NextResponse.json({ error: 'Could not save store settings' }, { status: 500 });
    } else {
      const { error } = await admin.from('tenant_settings').insert({
        tenant_id: ctx.tenantId,
        commerce_config: parsed.data,
      });
      if (error) return NextResponse.json({ error: 'Could not save store settings' }, { status: 500 });
    }

    await admin.from('audit_logs').insert({
      tenant_id: ctx.tenantId,
      actor_user_id: ctx.userId,
      action: 'commerce.settings_updated',
      target_type: 'tenant_settings',
      target_id: ctx.tenantId,
    });

    return NextResponse.json({ ok: true, config: parsed.data });
  } catch (err) {
    return toErrorResponse(err);
  }
}
