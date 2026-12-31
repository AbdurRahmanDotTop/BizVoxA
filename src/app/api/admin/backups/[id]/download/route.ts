import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { requirePlatformRole } from '@/lib/auth/platform';
import { toErrorResponse } from '@/lib/auth/account';
import { createServiceClient } from '@/lib/supabase/service';
import { BACKUP_BUCKET } from '@/lib/admin/backup-engine';

export async function GET(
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
      .select('id, scope, tenant_id, tenant_slug_snapshot, storage_bucket, storage_path, sha256_checksum, created_at')
      .eq('id', id)
      .maybeSingle();

    if (!meta || !meta.storage_path) {
      return NextResponse.json({ error: 'Backup archive not found' }, { status: 404 });
    }

    const { data: blob, error } = await admin.storage
      .from(meta.storage_bucket || BACKUP_BUCKET)
      .download(meta.storage_path);
    if (error || !blob) {
      return NextResponse.json({ error: 'Could not download backup archive' }, { status: 500 });
    }

    await admin.from('audit_logs').insert({
      tenant_id: meta.scope === 'tenant' ? meta.tenant_id : null,
      actor_user_id: operator.userId,
      actor_platform_role: 'super_admin',
      action: 'backup.downloaded',
      target_type: 'tenant_backup',
      target_id: id,
    });

    const stamp = meta.created_at.slice(0, 10);
    const filename =
      meta.scope === 'platform'
        ? `bizvoxa-platform-backup-${stamp}-${id.slice(0, 8)}.json`
        : `bizvoxa-company-${meta.tenant_slug_snapshot ?? 'tenant'}-${stamp}-${id.slice(0, 8)}.json`;

    const bytes = await blob.arrayBuffer();
    return new NextResponse(bytes, {
      status: 200,
      headers: {
        'content-type': 'application/json; charset=utf-8',
        'content-disposition': `attachment; filename="${filename}"`,
        'x-bizvoxa-sha256': meta.sha256_checksum ?? '',
        'cache-control': 'no-store',
      },
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}
