import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { requirePermission } from '@/lib/tenancy/context';
import { toErrorResponse } from '@/lib/auth/account';
import { createServiceClient } from '@/lib/supabase/service';
import { testGatewayConnection, type DecryptedConnectionRow } from '@/lib/payments/checkout-engine';

const TestSchema = z.object({ id: z.string().uuid() });

/** Tenant-scoped live gateway health check (strictly isolated to `ctx.tenantId`). */
export async function POST(request: NextRequest) {
  try {
    const ctx = await requirePermission('settings:write');
    const parsed = TestSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return NextResponse.json({ error: 'Valid gateway id required.' }, { status: 400 });

    const admin = createServiceClient();
    const { data: conn } = await admin
      .from('payment_provider_connections')
      .select('id, tenant_id, provider, environment, display_label, key_id_enc, key_secret_enc, webhook_secret_enc, public_config, is_active')
      .eq('id', parsed.data.id)
      .eq('tenant_id', ctx.tenantId)
      .maybeSingle();

    if (!conn) return NextResponse.json({ error: 'Workspace gateway not found.' }, { status: 404 });

    const result = await testGatewayConnection(conn as DecryptedConnectionRow);

    await admin
      .from('payment_provider_connections')
      .update({
        health_status: result.healthStatus,
        last_tested_at: result.checkedAt,
        last_error: result.ok ? null : result.summary,
        diagnostics_json: {
          code: result.code,
          summary: result.summary,
          details: result.details,
          webhookConfigured: result.webhookConfigured,
          latencyMs: result.latencyMs,
          checkedAt: result.checkedAt,
        },
        updated_at: new Date().toISOString(),
      })
      .eq('id', conn.id)
      .eq('tenant_id', ctx.tenantId);

    await admin.from('audit_logs').insert({
      tenant_id: ctx.tenantId,
      actor_user_id: ctx.userId,
      action: 'tenant_gateway.health_checked',
      target_type: 'payment_provider_connection',
      target_id: conn.id,
      metadata: { provider: conn.provider, health_status: result.healthStatus, ok: result.ok, code: result.code },
    });

    return NextResponse.json({ ok: true, result });
  } catch (err) {
    return toErrorResponse(err);
  }
}
