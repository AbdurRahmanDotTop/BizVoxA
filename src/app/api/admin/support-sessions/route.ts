import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { requirePlatformRole } from '@/lib/auth/platform';
import { toErrorResponse } from '@/lib/auth/account';
import { createServiceClient } from '@/lib/supabase/service';

const CreateSupportSchema = z.object({
  tenantId: z.string().uuid(),
  reason: z.string().trim().min(10).max(500),
  durationMinutes: z.number().int().min(5).max(60).default(30),
});

const EndSupportSchema = z.object({
  id: z.string().uuid(),
});

export async function GET() {
  try {
    await requirePlatformRole('super_admin');
    const admin = createServiceClient();
    const [sessionsRes, tenantsRes] = await Promise.all([
      admin.from('support_sessions').select('*').order('started_at', { ascending: false }).limit(100),
      admin.from('tenants').select('id, name, slug'),
    ]);
    const tMap = new Map((tenantsRes.data ?? []).map((t) => [t.id, t]));
    const rows = (sessionsRes.data ?? []).map((s) => ({
      ...s,
      tenantName: tMap.get(s.tenant_id)?.name ?? s.tenant_id,
    }));
    return NextResponse.json({ data: rows });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function POST(request: NextRequest) {
  try {
    const operator = await requirePlatformRole('super_admin');
    const parsed = CreateSupportSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return NextResponse.json({ error: 'Reason (min 10 chars) and tenantId required' }, { status: 400 });

    const startedAt = new Date();
    const expiresAt = new Date(startedAt.getTime() + parsed.data.durationMinutes * 60_000);
    const admin = createServiceClient();
    const { data, error } = await admin
      .from('support_sessions')
      .insert({
        operator_user_id: operator.userId,
        tenant_id: parsed.data.tenantId,
        reason: parsed.data.reason,
        read_only: true,
        started_at: startedAt.toISOString(),
        expires_at: expiresAt.toISOString(),
      })
      .select('*')
      .single();
    if (error || !data) return NextResponse.json({ error: 'Could not start support session' }, { status: 500 });

    await admin.from('audit_logs').insert({
      tenant_id: parsed.data.tenantId,
      actor_user_id: operator.userId,
      actor_platform_role: 'super_admin',
      action: 'support_session.started',
      target_type: 'support_session',
      target_id: data.id,
      metadata: { duration_minutes: parsed.data.durationMinutes, read_only: true, reason: parsed.data.reason },
    });
    return NextResponse.json({ ok: true, data }, { status: 201 });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function PATCH(request: NextRequest) {
  try {
    const operator = await requirePlatformRole('super_admin');
    const parsed = EndSupportSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return NextResponse.json({ error: 'Invalid session id' }, { status: 400 });
    const admin = createServiceClient();
    const { data, error } = await admin
      .from('support_sessions')
      .update({ ended_at: new Date().toISOString() })
      .eq('id', parsed.data.id)
      .select('*')
      .maybeSingle();
    if (error || !data) return NextResponse.json({ error: 'Could not end session' }, { status: 500 });
    await admin.from('audit_logs').insert({
      tenant_id: data.tenant_id,
      actor_user_id: operator.userId,
      actor_platform_role: 'super_admin',
      action: 'support_session.ended',
      target_type: 'support_session',
      target_id: data.id,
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
    if (!z.string().uuid().safeParse(id).success) {
      return NextResponse.json({ error: 'Invalid session id' }, { status: 400 });
    }
    const admin = createServiceClient();
    const { data: existing } = await admin.from('support_sessions').select('id, tenant_id, ended_at, expires_at').eq('id', id).maybeSingle();
    if (!existing) return NextResponse.json({ error: 'Support session not found' }, { status: 404 });

    const { error } = await admin.from('support_sessions').delete().eq('id', id);
    if (error) return NextResponse.json({ error: 'Could not delete support session' }, { status: 500 });

    await admin.from('audit_logs').insert({
      tenant_id: existing.tenant_id,
      actor_user_id: operator.userId,
      actor_platform_role: 'super_admin',
      action: 'support_session.deleted',
      target_type: 'support_session',
      target_id: id,
    });
    return NextResponse.json({ ok: true, deletedId: id });
  } catch (err) {
    return toErrorResponse(err);
  }
}
