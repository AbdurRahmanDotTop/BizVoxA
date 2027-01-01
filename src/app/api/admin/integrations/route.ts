import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { requirePlatformRole } from '@/lib/auth/platform';
import { toErrorResponse } from '@/lib/auth/account';
import { createServiceClient } from '@/lib/supabase/service';

const ToggleIntegrationSchema = z.object({
  kind: z.enum(['whatsapp', 'payment', 'channel']),
  id: z.string().uuid(),
  active: z.boolean(),
});

/** Non-secret integration directory across ALL companies (zero tokens/secrets exposed). */
export async function GET() {
  try {
    await requirePlatformRole('super_admin');
    const admin = createServiceClient();

    const [tenantsRes, waRes, payRes, chRes, calRes] = await Promise.all([
      admin.from('tenants').select('id, name, slug'),
      admin.from('wa_connections').select('id, tenant_id, waba_id, phone_number_id, display_phone_number, verified_name, onboarding_mode, is_coexistence, status, quality_rating, messaging_tier, last_health_check_at'),
      admin.from('payment_provider_connections').select('id, tenant_id, provider, environment, display_label, is_active, health_status, last_error, last_tested_at, created_at'),
      admin.from('channel_connections').select('id, tenant_id, channel, status, created_at'),
      admin.from('meeting_integrations').select('id, tenant_id, provider, external_account_email, status, created_at'),
    ]);

    const tMap = new Map((tenantsRes.data ?? []).map((t) => [t.id, t]));
    const attachTenant = <T extends { tenant_id: string }>(rows: T[] | null) =>
      (rows ?? []).map((r) => ({ ...r, tenantName: tMap.get(r.tenant_id)?.name ?? r.tenant_id }));

    return NextResponse.json({
      whatsapp: attachTenant(waRes.data),
      payments: attachTenant(payRes.data),
      channels: attachTenant(chRes.data),
      calendars: attachTenant(calRes.data),
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function PATCH(request: NextRequest) {
  try {
    const operator = await requirePlatformRole('super_admin');
    const parsed = ToggleIntegrationSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return NextResponse.json({ error: 'Invalid integration toggle payload' }, { status: 400 });

    const admin = createServiceClient();
    let tenantId: string | null = null;
    if (parsed.data.kind === 'payment') {
      const { data, error } = await admin
        .from('payment_provider_connections')
        .update({ is_active: parsed.data.active, updated_at: new Date().toISOString() })
        .eq('id', parsed.data.id)
        .select('tenant_id')
        .maybeSingle();
      if (error || !data) return NextResponse.json({ error: 'Payment connection not found' }, { status: 404 });
      tenantId = data.tenant_id;
    } else if (parsed.data.kind === 'whatsapp') {
      const { data, error } = await admin
        .from('wa_connections')
        .update({ status: parsed.data.active ? 'connected' : 'restricted', updated_at: new Date().toISOString() })
        .eq('id', parsed.data.id)
        .select('tenant_id')
        .maybeSingle();
      if (error || !data) return NextResponse.json({ error: 'WhatsApp connection not found' }, { status: 404 });
      tenantId = data.tenant_id;
    } else {
      const { data, error } = await admin
        .from('channel_connections')
        .update({ status: parsed.data.active ? 'connected' : 'disabled' })
        .eq('id', parsed.data.id)
        .select('tenant_id')
        .maybeSingle();
      if (error || !data) return NextResponse.json({ error: 'Channel connection not found' }, { status: 404 });
      tenantId = data.tenant_id;
    }

    await admin.from('audit_logs').insert({
      tenant_id: tenantId,
      actor_user_id: operator.userId,
      actor_platform_role: 'super_admin',
      action: `integration.${parsed.data.kind}_${parsed.data.active ? 'enabled' : 'disabled'}`,
      target_type: `${parsed.data.kind}_connection`,
      target_id: parsed.data.id,
    });

    return NextResponse.json({ ok: true });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const operator = await requirePlatformRole('super_admin');
    const kind = (request.nextUrl.searchParams.get('kind') ?? '').trim();
    const id = (request.nextUrl.searchParams.get('id') ?? '').trim();
    if (!['whatsapp', 'payment', 'channel', 'calendar'].includes(kind) || !z.string().uuid().safeParse(id).success) {
      return NextResponse.json({ error: 'Invalid integration kind or id' }, { status: 400 });
    }
    const admin = createServiceClient();
    const table =
      kind === 'whatsapp'
        ? 'wa_connections'
        : kind === 'payment'
          ? 'payment_provider_connections'
          : kind === 'channel'
            ? 'channel_connections'
            : 'meeting_integrations';

    const { data: existing } = await admin.from(table).select('id, tenant_id').eq('id', id).maybeSingle();
    if (!existing) return NextResponse.json({ error: 'Integration connection not found' }, { status: 404 });

    const { error } = await admin.from(table).delete().eq('id', id);
    if (error) return NextResponse.json({ error: 'Could not delete integration connection' }, { status: 500 });

    await admin.from('audit_logs').insert({
      tenant_id: existing.tenant_id,
      actor_user_id: operator.userId,
      actor_platform_role: 'super_admin',
      action: `integration.${kind}_deleted`,
      target_type: `${kind}_connection`,
      target_id: id,
    });
    return NextResponse.json({ ok: true, deletedId: id });
  } catch (err) {
    return toErrorResponse(err);
  }
}
