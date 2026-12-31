import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { requirePlatformRole } from '@/lib/auth/platform';
import { toErrorResponse } from '@/lib/auth/account';
import { createServiceClient } from '@/lib/supabase/service';
import { BACKUP_BUCKET } from '@/lib/admin/backup-engine';

export async function DELETE(
  _request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const operator = await requirePlatformRole('super_admin');
    const { id } = await context.params;
    if (!z.string().uuid().safeParse(id).success) {
      return NextResponse.json({ error: 'Invalid backup id' }, { status: 400 });
    }

    const admin = createServiceClient();
    const { data: meta } = await admin
      .from('tenant_backups')
      .select('id, scope, tenant_id, storage_bucket, storage_path')
      .eq('id', id)
      .maybeSingle();

    if (!meta) return NextResponse.json({ error: 'Backup not found' }, { status: 404 });

    if (meta.storage_path) {
      await admin.storage.from(meta.storage_bucket || BACKUP_BUCKET).remove([meta.storage_path]);
    }

    const { error } = await admin.from('tenant_backups').delete().eq('id', id);
    if (error) return NextResponse.json({ error: 'Could not delete backup record' }, { status: 500 });

    await admin.from('audit_logs').insert({
      tenant_id: meta.scope === 'tenant' ? meta.tenant_id : null,
      actor_user_id: operator.userId,
      actor_platform_role: 'super_admin',
      action: 'backup.deleted',
      target_type: 'tenant_backup',
      target_id: id,
    });

    return NextResponse.json({ ok: true, deletedId: id });
  } catch (err) {
    return toErrorResponse(err);
  }
}
