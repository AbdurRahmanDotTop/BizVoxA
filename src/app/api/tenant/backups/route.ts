import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { requirePermission } from '@/lib/tenancy/context';
import { toErrorResponse } from '@/lib/auth/account';
import { createServiceClient } from '@/lib/supabase/service';
import {
  ALL_BACKUP_SECTION_KEYS,
  BACKUP_SECTIONS,
  generateAndStoreBackup,
  type BackupSectionKey,
} from '@/lib/admin/backup-engine';

const SectionEnum = z.enum(ALL_BACKUP_SECTION_KEYS as [BackupSectionKey, ...BackupSectionKey[]]);

const CreateTenantBackupSchema = z.object({
  selectedSections: z.array(SectionEnum).min(1).max(ALL_BACKUP_SECTION_KEYS.length).optional(),
});

/**
 * Tenant-Scoped Backup Management API (Full + Section-Wise).
 * Strictly isolated to `ctx.tenantId` — NEVER exposes platform backups or other tenants!
 */
export async function GET() {
  try {
    const ctx = await requirePermission('settings:write');
    const admin = createServiceClient();

    const { data: backups, error } = await admin
      .from('tenant_backups')
      .select('id, scope, tenant_id, tenant_slug_snapshot, backup_kind, status, format, record_count, media_manifest_count, size_bytes, sha256_checksum, included_tables, exclude_secrets, error_message, created_at, completed_at, restored_at')
      .eq('scope', 'tenant')
      .eq('tenant_id', ctx.tenantId)
      .order('created_at', { ascending: false })
      .limit(100);

    if (error) {
      return NextResponse.json({ error: 'Could not load backup history' }, { status: 500 });
    }

    return NextResponse.json({
      tenantId: ctx.tenantId,
      sections: BACKUP_SECTIONS.map((s) => ({ key: s.key, label: s.label, description: s.description })),
      data: backups ?? [],
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function POST(request: NextRequest) {
  try {
    const ctx = await requirePermission('settings:write');
    const parsed = CreateTenantBackupSchema.safeParse(await request.json().catch(() => ({})));
    if (!parsed.success) {
      return NextResponse.json({ error: 'Invalid backup sections selected.' }, { status: 400 });
    }

    const admin = createServiceClient();
    const { backupId, record } = await generateAndStoreBackup({
      admin,
      scope: 'tenant',
      tenantId: ctx.tenantId,
      backupKind: 'manual',
      actorUserId: ctx.userId,
      actorPlatformRole: null,
      selectedSections: parsed.data.selectedSections,
    });

    return NextResponse.json({ ok: true, backupId, data: record }, { status: 201 });
  } catch (err) {
    if (err instanceof Error && !('status' in err)) {
      return NextResponse.json({ error: err.message }, { status: 500 });
    }
    return toErrorResponse(err);
  }
}
