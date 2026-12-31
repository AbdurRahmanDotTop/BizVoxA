import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { requirePermission } from '@/lib/tenancy/context';
import { toErrorResponse } from '@/lib/auth/account';
import { createServiceClient } from '@/lib/supabase/service';
import {
  BACKUP_BUCKET,
  buildBackupZipBytes,
  sha256Hex,
  type BackupBundle,
} from '@/lib/admin/backup-engine';

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const ctx = await requirePermission('settings:write');
    const { id } = await context.params;
    if (!z.string().uuid().safeParse(id).success) {
      return NextResponse.json({ error: 'Invalid backup id' }, { status: 400 });
    }
    const format = (request.nextUrl.searchParams.get('format') ?? 'zip').toLowerCase();
    if (format !== 'zip' && format !== 'json') {
      return NextResponse.json({ error: 'Format must be zip or json.' }, { status: 400 });
    }

    const admin = createServiceClient();
    const { data: meta } = await admin
      .from('tenant_backups')
      .select('id, scope, tenant_id, tenant_slug_snapshot, storage_bucket, storage_path, sha256_checksum')
      .eq('id', id)
      .maybeSingle();

    if (!meta || meta.scope !== 'tenant' || meta.tenant_id !== ctx.tenantId || !meta.storage_path) {
      return NextResponse.json({ error: 'Backup not found' }, { status: 404 });
    }

    const { data: blob, error } = await admin.storage
      .from(meta.storage_bucket || BACKUP_BUCKET)
      .download(meta.storage_path);
    if (error || !blob) {
      return NextResponse.json({ error: 'Backup file unavailable in storage' }, { status: 404 });
    }

    const buf = Buffer.from(await blob.arrayBuffer());
    if (meta.sha256_checksum && sha256Hex(buf) !== meta.sha256_checksum) {
      return NextResponse.json({ error: 'Backup integrity check failed (SHA-256 mismatch).' }, { status: 409 });
    }

    await admin.from('audit_logs').insert({
      tenant_id: ctx.tenantId,
      actor_user_id: ctx.userId,
      action: 'backup.downloaded',
      target_type: 'tenant_backup',
      target_id: id,
      metadata: { format },
    });

    const slug = (meta.tenant_slug_snapshot ?? 'company').replace(/[^a-zA-Z0-9_-]/g, '_');
    const shortId = id.slice(0, 8);

    if (format === 'json') {
      return new NextResponse(buf, {
        status: 200,
        headers: {
          'content-type': 'application/json; charset=utf-8',
          'content-disposition': `attachment; filename="BizVoxa-Backup-${slug}-${shortId}.json"`,
          'x-content-type-options': 'nosniff',
          'cache-control': 'no-store',
        },
      });
    }

    const bundle = JSON.parse(buf.toString('utf8')) as BackupBundle;
    const zipBytes = buildBackupZipBytes(bundle);
    return new NextResponse(Buffer.from(zipBytes), {
      status: 200,
      headers: {
        'content-type': 'application/zip',
        'content-disposition': `attachment; filename="BizVoxa-Backup-${slug}-${shortId}.zip"`,
        'x-content-type-options': 'nosniff',
        'cache-control': 'no-store',
      },
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}
