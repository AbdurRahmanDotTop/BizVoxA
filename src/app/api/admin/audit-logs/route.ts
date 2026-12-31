import { NextResponse, type NextRequest } from 'next/server';
import { requirePlatformRole } from '@/lib/auth/platform';
import { toErrorResponse } from '@/lib/auth/account';
import { createServiceClient } from '@/lib/supabase/service';

/** Strictly read-only immutable audit log explorer (never supports edit/delete). */
export async function GET(request: NextRequest) {
  try {
    await requirePlatformRole('security_audit');
    const action = (request.nextUrl.searchParams.get('action') ?? '').trim();
    const tenantId = (request.nextUrl.searchParams.get('tenantId') ?? '').trim();
    const limit = Math.min(300, Math.max(10, Number(request.nextUrl.searchParams.get('limit') ?? '100')));

    const admin = createServiceClient();
    let query = admin
      .from('audit_logs')
      .select('id, tenant_id, actor_user_id, actor_platform_role, action, target_type, target_id, metadata, created_at')
      .order('created_at', { ascending: false })
      .limit(limit);

    if (action) query = query.ilike('action', `%${action}%`);
    if (tenantId) query = query.eq('tenant_id', tenantId);

    const [logsRes, tenantsRes, usersRes] = await Promise.all([
      query,
      admin.from('tenants').select('id, name, slug'),
      admin.auth.admin.listUsers({ perPage: 200 }),
    ]);

    if (logsRes.error) return NextResponse.json({ error: 'Could not load audit logs' }, { status: 500 });

    const tMap = new Map((tenantsRes.data ?? []).map((t) => [t.id, t.name]));
    const uMap = new Map((usersRes.data?.users ?? []).map((u) => [u.id, u.email ?? u.id]));

    const rows = (logsRes.data ?? []).map((l) => ({
      ...l,
      tenantName: l.tenant_id ? (tMap.get(l.tenant_id) ?? l.tenant_id) : 'Platform-wide',
      actorEmail: l.actor_user_id ? (uMap.get(l.actor_user_id) ?? l.actor_user_id) : 'System',
    }));

    return NextResponse.json({ data: rows });
  } catch (err) {
    return toErrorResponse(err);
  }
}
