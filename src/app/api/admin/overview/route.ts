import { NextResponse } from 'next/server';
import { requirePlatformRole } from '@/lib/auth/platform';
import { toErrorResponse } from '@/lib/auth/account';
import { createServiceClient } from '@/lib/supabase/service';

export async function GET() {
  try {
    await requirePlatformRole('super_admin');
    const admin = createServiceClient();

    const [
      tenantsRes,
      plansRes,
      subsRes,
      flagsRes,
      tagsRes,
      inquiriesRes,
      backupsRes,
      schedulesRes,
      supportRes,
      auditRes,
      usersRes,
    ] = await Promise.all([
      admin.from('tenants').select('id, status', { count: 'exact' }),
      admin.from('plans').select('id', { count: 'exact', head: true }),
      admin.from('subscriptions').select('id, status', { count: 'exact' }),
      admin.from('feature_flags').select('key', { count: 'exact', head: true }),
      admin.from('tracking_tags').select('id, enabled', { count: 'exact' }),
      admin.from('public_inquiries').select('id, status', { count: 'exact' }),
      admin.from('tenant_backups').select('id, status, size_bytes', { count: 'exact' }),
      admin.from('backup_schedules').select('id, enabled', { count: 'exact' }),
      admin.from('support_sessions').select('id, ended_at', { count: 'exact' }),
      admin.from('audit_logs').select('id, action, target_type, target_id, tenant_id, actor_user_id, actor_platform_role, metadata, created_at').order('created_at', { ascending: false }).limit(12),
      admin.auth.admin.listUsers({ perPage: 200 }),
    ]);

    const tenants = tenantsRes.data ?? [];
    const backups = backupsRes.data ?? [];
    const totalBackupBytes = backups.reduce((sum, b) => sum + Number(b.size_bytes ?? 0), 0);

    return NextResponse.json({
      counts: {
        tenantsTotal: tenantsRes.count ?? tenants.length,
        tenantsActive: tenants.filter((t) => t.status === 'active').length,
        tenantsSuspended: tenants.filter((t) => t.status === 'suspended').length,
        usersTotal: usersRes.data?.users?.length ?? 0,
        plansTotal: plansRes.count ?? 0,
        subscriptionsActive: (subsRes.data ?? []).filter((s) => s.status === 'active' || s.status === 'trialing').length,
        featureFlagsTotal: flagsRes.count ?? 0,
        trackingTagsTotal: tagsRes.count ?? 0,
        trackingTagsEnabled: (tagsRes.data ?? []).filter((t) => t.enabled).length,
        inquiriesOpen: (inquiriesRes.data ?? []).filter((i) => i.status === 'new').length,
        backupsTotal: backupsRes.count ?? backups.length,
        backupsSizeBytes: totalBackupBytes,
        schedulesActive: (schedulesRes.data ?? []).filter((s) => s.enabled).length,
        supportSessionsOpen: (supportRes.data ?? []).filter((s) => !s.ended_at).length,
      },
      recentAudit: auditRes.data ?? [],
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}
