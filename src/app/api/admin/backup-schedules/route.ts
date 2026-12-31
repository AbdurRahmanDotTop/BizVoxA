import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { requirePlatformRole } from '@/lib/auth/platform';
import { toErrorResponse } from '@/lib/auth/account';
import { createServiceClient } from '@/lib/supabase/service';
import { computeNextRunIso } from '@/lib/admin/backup-engine';

const CreateScheduleSchema = z
  .object({
    name: z.string().trim().min(2).max(120),
    scope: z.enum(['tenant', 'platform']),
    tenantId: z.string().uuid().nullable().optional(),
    cadence: z.enum(['daily', 'weekly', 'monthly']).default('daily'),
    hourUtc: z.number().int().min(0).max(23).default(2),
    retentionCount: z.number().int().min(1).max(365).default(14),
    enabled: z.boolean().default(true),
  })
  .superRefine((v, ctx) => {
    if (v.scope === 'tenant' && !v.tenantId) {
      ctx.addIssue({ code: 'custom', path: ['tenantId'], message: 'tenantId required for company schedule' });
    }
  });

const PatchScheduleSchema = z.object({
  id: z.string().uuid(),
  name: z.string().trim().min(2).max(120).optional(),
  enabled: z.boolean().optional(),
  cadence: z.enum(['daily', 'weekly', 'monthly']).optional(),
  hourUtc: z.number().int().min(0).max(23).optional(),
  retentionCount: z.number().int().min(1).max(365).optional(),
});

export async function GET() {
  try {
    await requirePlatformRole('super_admin');
    const admin = createServiceClient();
    const [schedRes, tenantsRes] = await Promise.all([
      admin.from('backup_schedules').select('*').order('created_at', { ascending: false }),
      admin.from('tenants').select('id, name, slug'),
    ]);
    if (schedRes.error) return NextResponse.json({ error: 'Could not load schedules' }, { status: 500 });
    const tMap = new Map((tenantsRes.data ?? []).map((t) => [t.id, t]));
    const rows = (schedRes.data ?? []).map((s) => ({
      ...s,
      tenantName: s.scope === 'platform' ? 'All Companies (Platform-Wide)' : (tMap.get(s.tenant_id)?.name ?? s.tenant_id),
    }));
    return NextResponse.json({ data: rows });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function POST(request: NextRequest) {
  try {
    const operator = await requirePlatformRole('super_admin');
    const parsed = CreateScheduleSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return NextResponse.json({ error: 'Invalid schedule payload', issues: parsed.error.flatten().fieldErrors }, { status: 400 });

    const admin = createServiceClient();
    const nextRunAt = computeNextRunIso(parsed.data.cadence, parsed.data.hourUtc);
    const { data, error } = await admin
      .from('backup_schedules')
      .insert({
        name: parsed.data.name,
        scope: parsed.data.scope,
        tenant_id: parsed.data.scope === 'tenant' ? parsed.data.tenantId : null,
        cadence: parsed.data.cadence,
        hour_utc: parsed.data.hourUtc,
        retention_count: parsed.data.retentionCount,
        enabled: parsed.data.enabled,
        next_run_at: nextRunAt,
        created_by: operator.userId,
      })
      .select('*')
      .single();
    if (error || !data) return NextResponse.json({ error: 'Could not create backup schedule' }, { status: 500 });

    await admin.from('audit_logs').insert({
      tenant_id: data.tenant_id,
      actor_user_id: operator.userId,
      actor_platform_role: 'super_admin',
      action: 'backup_schedule.created',
      target_type: 'backup_schedule',
      target_id: data.id,
      metadata: { scope: data.scope, cadence: data.cadence, retention_count: data.retention_count },
    });
    return NextResponse.json({ ok: true, data }, { status: 201 });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function PATCH(request: NextRequest) {
  try {
    const operator = await requirePlatformRole('super_admin');
    const parsed = PatchScheduleSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return NextResponse.json({ error: 'Invalid schedule update' }, { status: 400 });

    const admin = createServiceClient();
    const { data: current } = await admin.from('backup_schedules').select('cadence, hour_utc').eq('id', parsed.data.id).maybeSingle();
    if (!current) return NextResponse.json({ error: 'Schedule not found' }, { status: 404 });

    const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
    if (parsed.data.name !== undefined) patch.name = parsed.data.name;
    if (parsed.data.enabled !== undefined) patch.enabled = parsed.data.enabled;
    if (parsed.data.cadence !== undefined) patch.cadence = parsed.data.cadence;
    if (parsed.data.hourUtc !== undefined) patch.hour_utc = parsed.data.hourUtc;
    if (parsed.data.retentionCount !== undefined) patch.retention_count = parsed.data.retentionCount;
    if (parsed.data.cadence !== undefined || parsed.data.hourUtc !== undefined) {
      patch.next_run_at = computeNextRunIso(
        parsed.data.cadence ?? (current.cadence as 'daily' | 'weekly' | 'monthly'),
        parsed.data.hourUtc ?? Number(current.hour_utc)
      );
    }

    const { data, error } = await admin.from('backup_schedules').update(patch).eq('id', parsed.data.id).select('*').maybeSingle();
    if (error || !data) return NextResponse.json({ error: 'Schedule not found' }, { status: 404 });

    await admin.from('audit_logs').insert({
      tenant_id: data.tenant_id,
      actor_user_id: operator.userId,
      actor_platform_role: 'super_admin',
      action: 'backup_schedule.updated',
      target_type: 'backup_schedule',
      target_id: data.id,
      metadata: parsed.data,
    });
    return NextResponse.json({ ok: true, data });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const operator = await requirePlatformRole('super_admin');
    const id = (request.nextUrl.searchParams.get('id') ?? '').trim();
    if (!z.string().uuid().safeParse(id).success) return NextResponse.json({ error: 'Invalid schedule id' }, { status: 400 });
    const admin = createServiceClient();
    const { data: deleted } = await admin.from('backup_schedules').delete().eq('id', id).select('id').maybeSingle();
    if (!deleted) return NextResponse.json({ error: 'Schedule not found' }, { status: 404 });
    await admin.from('audit_logs').insert({
      tenant_id: null,
      actor_user_id: operator.userId,
      actor_platform_role: 'super_admin',
      action: 'backup_schedule.deleted',
      target_type: 'backup_schedule',
      target_id: id,
    });
    return NextResponse.json({ ok: true, deletedId: id });
  } catch (err) {
    return toErrorResponse(err);
  }
}
