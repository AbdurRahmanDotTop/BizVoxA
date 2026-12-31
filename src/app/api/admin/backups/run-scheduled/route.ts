import { NextResponse } from 'next/server';
import { requirePlatformRole } from '@/lib/auth/platform';
import { toErrorResponse } from '@/lib/auth/account';
import { createServiceClient } from '@/lib/supabase/service';
import {
  BACKUP_BUCKET,
  computeNextRunIso,
  generateAndStoreBackup,
} from '@/lib/admin/backup-engine';

/** Runs all enabled due automatic backup schedules and enforces retention counts. */
export async function POST() {
  try {
    const operator = await requirePlatformRole('super_admin');
    const admin = createServiceClient();
    const nowIso = new Date().toISOString();

    const { data: schedules, error } = await admin
      .from('backup_schedules')
      .select('*')
      .eq('enabled', true)
      .lte('next_run_at', nowIso);

    if (error) return NextResponse.json({ error: 'Could not query due schedules' }, { status: 500 });

    const ran: Array<{ scheduleId: string; backupId: string }> = [];
    for (const s of schedules ?? []) {
      const res = await generateAndStoreBackup({
        admin,
        scope: s.scope,
        tenantId: s.tenant_id,
        backupKind: 'scheduled',
        actorUserId: operator.userId,
      });
      ran.push({ scheduleId: s.id, backupId: res.backupId });

      // Enforce retention count cleanly
      let listQuery = admin
        .from('tenant_backups')
        .select('id, storage_bucket, storage_path')
        .eq('scope', s.scope)
        .eq('backup_kind', 'scheduled')
        .order('created_at', { ascending: false });
      listQuery = s.tenant_id ? listQuery.eq('tenant_id', s.tenant_id) : listQuery.is('tenant_id', null);
      const { data: oldRows } = await listQuery;
      for (const stale of (oldRows ?? []).slice(s.retention_count)) {
        if (stale.storage_path) {
          await admin.storage.from(stale.storage_bucket || BACKUP_BUCKET).remove([stale.storage_path]);
        }
        await admin.from('tenant_backups').delete().eq('id', stale.id);
      }

      await admin
        .from('backup_schedules')
        .update({
          last_run_at: nowIso,
          next_run_at: computeNextRunIso(s.cadence, s.hour_utc),
          updated_at: nowIso,
        })
        .eq('id', s.id);
    }

    return NextResponse.json({ ok: true, executedCount: ran.length, executed: ran });
  } catch (err) {
    return toErrorResponse(err);
  }
}
