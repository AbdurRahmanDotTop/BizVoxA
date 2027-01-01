import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { requirePlatformRole } from '@/lib/auth/platform';
import { toErrorResponse } from '@/lib/auth/account';
import { createServiceClient } from '@/lib/supabase/service';

const ResolveAlertSchema = z.object({
  runId: z.string().uuid(),
  alertId: z.string().trim().min(1).max(120),
});

/** Allows Super Admin to mark a pending Meta policy/schema alert as reviewed. */
export async function PATCH(request: NextRequest) {
  try {
    const operator = await requirePlatformRole('super_admin');
    const parsed = ResolveAlertSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json({ error: 'Invalid alert review payload' }, { status: 400 });
    }

    const admin = createServiceClient();
    const { data: run, error: fetchErr } = await admin
      .from('meta_pricing_sync_runs')
      .select('id, pending_alerts_json')
      .eq('id', parsed.data.runId)
      .maybeSingle();

    if (fetchErr || !run) {
      return NextResponse.json({ error: 'Sync run not found' }, { status: 404 });
    }

    const alerts = Array.isArray(run.pending_alerts_json) ? run.pending_alerts_json : [];
    const updated = alerts.map((a) => {
      const item = a as Record<string, unknown>;
      if (item.id === parsed.data.alertId) {
        return { ...item, resolved: true, resolvedAt: new Date().toISOString(), resolvedBy: operator.userId };
      }
      return item;
    });
    const unresolvedCount = updated.filter((a) => !((a as { resolved?: boolean }).resolved)).length;

    const { error: updErr } = await admin
      .from('meta_pricing_sync_runs')
      .update({ pending_alerts_json: updated })
      .eq('id', parsed.data.runId);
    if (updErr) return NextResponse.json({ error: 'Could not update alert status' }, { status: 500 });

    const { data: setting } = await admin
      .from('platform_settings')
      .select('value_json')
      .eq('key', 'meta_whatsapp_pricing_meta')
      .maybeSingle();
    if (setting?.value_json) {
      await admin
        .from('platform_settings')
        .update({
          value_json: {
            ...(setting.value_json as Record<string, unknown>),
            pendingAlertsCount: unresolvedCount,
            ...(unresolvedCount === 0 ? { verificationStatus: 'verified' } : {}),
          },
          updated_at: new Date().toISOString(),
          updated_by: operator.userId,
        })
        .eq('key', 'meta_whatsapp_pricing_meta');
    }

    await admin.from('audit_logs').insert({
      tenant_id: null,
      actor_user_id: operator.userId,
      actor_platform_role: 'super_admin',
      action: 'meta_pricing.alert_resolved',
      target_type: 'meta_pricing_sync_run',
      target_id: parsed.data.runId,
      metadata: { alert_id: parsed.data.alertId, remaining_alerts: unresolvedCount },
    });

    return NextResponse.json({ ok: true, remainingAlerts: unresolvedCount });
  } catch (err) {
    return toErrorResponse(err);
  }
}
