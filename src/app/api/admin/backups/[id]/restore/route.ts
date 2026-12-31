import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { requirePlatformRole } from '@/lib/auth/platform';
import { toErrorResponse } from '@/lib/auth/account';
import { createServiceClient } from '@/lib/supabase/service';
import { restoreFromStoredBackup } from '@/lib/admin/backup-engine';

const RestoreSchema = z.object({
  confirmPhrase: z.string().trim().min(5),
});

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const operator = await requirePlatformRole('super_admin');
    const { id } = await context.params;
    if (!z.string().uuid().safeParse(id).success) {
      return NextResponse.json({ error: 'Invalid backup id' }, { status: 400 });
    }

    const parsed = RestoreSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json({ error: 'Explicit confirmPhrase is required to restore.' }, { status: 400 });
    }

    const admin = createServiceClient();
    const { data: meta } = await admin
      .from('tenant_backups')
      .select('id, scope, tenant_slug_snapshot')
      .eq('id', id)
      .maybeSingle();

    if (!meta) return NextResponse.json({ error: 'Backup not found' }, { status: 404 });

    const expectedPhrase =
      meta.scope === 'platform'
        ? 'RESTORE PLATFORM'
        : `RESTORE ${meta.tenant_slug_snapshot ?? ''}`;
    if (parsed.data.confirmPhrase !== expectedPhrase) {
      return NextResponse.json(
        { error: `Confirmation mismatch. Type "${expectedPhrase}" exactly to restore.` },
        { status: 409 }
      );
    }

    const result = await restoreFromStoredBackup({
      admin,
      backupId: id,
      actorUserId: operator.userId,
    });

    return NextResponse.json({ ok: true, data: result });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Restore failed';
    if (msg.includes('SHA-256') || msg.includes('mismatch')) {
      return NextResponse.json({ error: msg }, { status: 422 });
    }
    return toErrorResponse(err);
  }
}
