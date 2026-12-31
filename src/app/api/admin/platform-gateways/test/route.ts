import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { requirePlatformRole } from '@/lib/auth/platform';
import { toErrorResponse } from '@/lib/auth/account';
import { createServiceClient } from '@/lib/supabase/service';
import { testGatewayConnection, type DecryptedConnectionRow } from '@/lib/payments/checkout-engine';

const TestSchema = z.object({ id: z.string().uuid() });

/**
 * Super Admin live health-check & credential validation endpoint for Platform Gateways.
 * Probes the real gateway API, updates `health_status`, `last_tested_at`, `last_error`,
 * `diagnostics_json`, and writes an immutable `audit_logs` entry. Never returns secrets.
 */
export async function POST(request: NextRequest) {
  try {
    const operator = await requirePlatformRole('super_admin');
    const parsed = TestSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json({ error: 'Valid gateway connection id is required.' }, { status: 400 });
    }

    const admin = createServiceClient();
    const { data: conn, error } = await admin
      .from('platform_payment_provider_connections')
      .select('id, provider, environment, display_label, key_id_enc, key_secret_enc, webhook_secret_enc, public_config, is_active')
      .eq('id', parsed.data.id)
      .maybeSingle();

    if (error || !conn) {
      return NextResponse.json({ error: 'Platform gateway connection not found.' }, { status: 404 });
    }

    const result = await testGatewayConnection(conn as DecryptedConnectionRow);

    await admin
      .from('platform_payment_provider_connections')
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
      .eq('id', conn.id);

    await admin.from('audit_logs').insert({
      tenant_id: null,
      actor_user_id: operator.userId,
      actor_platform_role: 'super_admin',
      action: 'platform_gateway.health_checked',
      target_type: 'platform_payment_provider_connection',
      target_id: conn.id,
      metadata: {
        provider: conn.provider,
        environment: conn.environment,
        health_status: result.healthStatus,
        ok: result.ok,
        code: result.code,
      },
    });

    return NextResponse.json({ ok: true, result });
  } catch (err) {
    return toErrorResponse(err);
  }
}
