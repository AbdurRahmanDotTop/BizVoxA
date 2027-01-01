import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { requirePlatformRole } from '@/lib/auth/platform';
import { toErrorResponse } from '@/lib/auth/account';
import { createServiceClient } from '@/lib/supabase/service';
import { ALL_BACKUP_SECTION_KEYS, generateAndStoreBackup, type BackupSectionKey } from '@/lib/admin/backup-engine';

const SectionEnum = z.enum(ALL_BACKUP_SECTION_KEYS as [BackupSectionKey, ...BackupSectionKey[]]);

const CreateBackupSchema = z
  .object({
    scope: z.enum(['tenant', 'platform']),
    tenantId: z.string().uuid().optional(),
    selectedSections: z.array(SectionEnum).min(1).optional(),
  })
  .superRefine((v, ctx) => {
    if (v.scope === 'tenant' && !v.tenantId) {
      ctx.addIssue({ code: 'custom', path: ['tenantId'], message: 'tenantId is required for company backups.' });
    }
  });

export async function GET(request: NextRequest) {
  try {
    await requirePlatformRole('super_admin');
    const tenantId = (request.nextUrl.searchParams.get('tenantId') ?? '').trim();
    const admin = createServiceClient();

    let query = admin
      .from('tenant_backups')
      .select('id, scope, tenant_id, tenant_slug_snapshot, backup_kind, status, format, storage_bucket, storage_path, record_count, media_manifest_count, size_bytes, sha256_checksum, included_tables, exclude_secrets, error_message, created_by, created_at, completed_at, restored_at, restored_by')
      .order('created_at', { ascending: false })
      .limit(200);

    if (tenantId) query = query.eq('tenant_id', tenantId);

    const [backupsRes, tenantsRes] = await Promise.all([
      query,
      admin.from('tenants').select('id, name, slug'),
    ]);

    if (backupsRes.error) return NextResponse.json({ error: 'Could not load backups' }, { status: 500 });
    const tMap = new Map((tenantsRes.data ?? []).map((t) => [t.id, t]));

    const rows = (backupsRes.data ?? []).map((b) => ({
      ...b,
      tenantName:
        b.scope === 'platform'
          ? 'All Companies (Platform-Wide)'
          : (b.tenant_id ? (tMap.get(b.tenant_id)?.name ?? b.tenant_slug_snapshot ?? b.tenant_id) : (b.tenant_slug_snapshot ?? 'Deleted company')),
    }));

    return NextResponse.json({ data: rows });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function POST(request: NextRequest) {
  try {
    const operator = await requirePlatformRole('super_admin');
    const parsed = CreateBackupSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json({ error: 'Invalid backup request', issues: parsed.error.flatten().fieldErrors }, { status: 400 });
    }

    const admin = createServiceClient();
    const result = await generateAndStoreBackup({
      admin,
      scope: parsed.data.scope,
      tenantId: parsed.data.scope === 'tenant' ? parsed.data.tenantId : null,
      backupKind: 'manual',
      actorUserId: operator.userId,
      actorPlatformRole: 'super_admin',
      selectedSections: parsed.data.selectedSections,
    });

    return NextResponse.json({ ok: true, data: result.record }, { status: 201 });
  } catch (err) {
    return toErrorResponse(err);
  }
}
