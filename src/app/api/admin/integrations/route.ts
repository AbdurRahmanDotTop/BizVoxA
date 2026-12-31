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
      admin.from('payment_provider_connections').select('id, tenant_id, provider, environment, display_label, is_active, created_at'),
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
      const { data } = await admin
        .from('payment_provider_connections')
        .update({ is_active: parsed.data.active, updated_at: new Date().toISOString() })
        .eq('id', parsed.data.id)
        .select('tenant_id')
        .maybeSingle();
      tenantId = data?.tenant_id ?? null;
    } else if (parsed.data.kind === 'whatsapp') {
      const { data } = await admin
        .from('wa_connections')
        .update({ status: parsed.data.active ? 'connected' : 'restricted', updated_at: new Date().toISOString() })
        .eq('id', parsed.data.id)
        .select('tenant_id')
        .maybeSingle();
      tenantId = data?.tenant_id ?? null;
    } else {
      const { data } = await admin
        .from('channel_connections')
        .update({ status: parsed.data.active ? 'connected' : 'disabled' })
        .eq('id', parsed.data.id)
        .select('tenant_id')
        .maybeSingle();
      tenantId = data?.tenant_id ?? null;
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
