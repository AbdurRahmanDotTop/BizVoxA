import { NextResponse, type NextRequest } from 'next/server';
import { requirePermission } from '@/lib/tenancy/context';
import { requireFeature } from '@/lib/billing/feature-access';
import { toErrorResponse } from '@/lib/auth/account';
import { createServiceClient } from '@/lib/supabase/service';
import {
  BookingPageConfigSchema,
  buildWhatsAppShareUrl,
  parseBookingPageConfig,
} from '@/lib/booking/share';

export const dynamic = 'force-dynamic';

/**
 * Tenant-Isolated Booking Page Settings, Shareable Link & WhatsApp Integration API.
 * Strictly scoped to `ctx.tenantId` — never leaks other tenants' slugs or configs.
 */
export async function GET(request: NextRequest) {
  try {
    const ctx = await requirePermission('bookings:read');
    await requireFeature('whatsapp_booking', ctx.tenantId);

    const admin = createServiceClient();
    const [tenantRes, settingsRes, waRes] = await Promise.all([
      admin.from('tenants').select('id, name, slug, status').eq('id', ctx.tenantId).maybeSingle(),
      admin.from('tenant_settings').select('booking_config, business_phone_e164, timezone').eq('tenant_id', ctx.tenantId).maybeSingle(),
      admin
        .from('wa_connections')
        .select('display_phone_number, status')
        .eq('tenant_id', ctx.tenantId)
        .eq('status', 'connected')
        .order('created_at', { ascending: true })
        .limit(1)
        .maybeSingle(),
    ]);

    if (!tenantRes.data) {
      return NextResponse.json({ error: 'Workspace not found.' }, { status: 404 });
    }

    const config = parseBookingPageConfig(settingsRes.data?.booking_config);
    const origin = request.nextUrl.origin;
    const bookingUrl = `${origin}/book/${tenantRes.data.slug}`;
    const resolvedWaNumber =
      config.whatsappNumber ||
      waRes.data?.display_phone_number ||
      settingsRes.data?.business_phone_e164 ||
      '';

    return NextResponse.json({
      tenantId: tenantRes.data.id,
      tenantName: tenantRes.data.name,
      slug: tenantRes.data.slug,
      bookingUrl,
      timezone: settingsRes.data?.timezone ?? 'Asia/Kolkata',
      waConnected: Boolean(waRes.data),
      whatsappNumber: resolvedWaNumber,
      waBookingUrls: {
        general: buildWhatsAppShareUrl({ phone: resolvedWaNumber, message: 'BOOK' }),
        appointment: buildWhatsAppShareUrl({ phone: resolvedWaNumber, message: 'APPOINTMENT' }),
        meeting: buildWhatsAppShareUrl({ phone: resolvedWaNumber, message: 'MEETING' }),
      },
      config,
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function PATCH(request: NextRequest) {
  try {
    const ctx = await requirePermission('bookings:configure');
    await requireFeature('whatsapp_booking', ctx.tenantId);

    const parsed = BookingPageConfigSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json(
        { error: 'Invalid booking settings payload', issues: parsed.error.flatten().fieldErrors },
        { status: 400 }
      );
    }

    if (!parsed.data.allowAppointments && !parsed.data.allowMeetings) {
      return NextResponse.json(
        { error: 'Enable at least one booking type (Appointments or Meetings).' },
        { status: 400 }
      );
    }

    const admin = createServiceClient();
    const { data, error } = await admin
      .from('tenant_settings')
      .upsert(
        {
          tenant_id: ctx.tenantId,
          booking_config: parsed.data,
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'tenant_id' }
      )
      .select('booking_config')
      .single();

    if (error || !data) {
      return NextResponse.json({ error: 'Could not save booking settings.' }, { status: 500 });
    }

    await admin.from('audit_logs').insert({
      tenant_id: ctx.tenantId,
      actor_user_id: ctx.userId,
      action: 'booking_settings.updated',
      target_type: 'tenant_settings',
      target_id: ctx.tenantId,
      metadata: {
        allowAppointments: parsed.data.allowAppointments,
        allowMeetings: parsed.data.allowMeetings,
        defaultKind: parsed.data.defaultKind,
      },
    });

    return NextResponse.json({ ok: true, config: parseBookingPageConfig(data.booking_config) });
  } catch (err) {
    return toErrorResponse(err);
  }
}
