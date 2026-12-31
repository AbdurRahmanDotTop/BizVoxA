import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { requirePermission } from '@/lib/tenancy/context';
import { toErrorResponse } from '@/lib/auth/account';
import { createServiceClient } from '@/lib/supabase/service';
import {
  ALL_BACKUP_SECTION_KEYS,
  restoreFromBundleObject,
  restoreFromStoredBackup,
  type BackupBundle,
  type BackupSectionKey,
} from '@/lib/admin/backup-engine';

const SectionEnum = z.enum(ALL_BACKUP_SECTION_KEYS as [BackupSectionKey, ...BackupSectionKey[]]);

const RestoreRequestSchema = z.object({
  confirmPhrase: z.literal('RESTORE'),
  backupId: z.string().uuid().optional(),
  uploadedBundle: z.record(z.string(), z.unknown()).optional(),
  selectedSections: z.array(SectionEnum).min(1).max(ALL_BACKUP_SECTION_KEYS.length).optional(),
});

/**
 * Tenant-Scoped Backup Restore API (Full OR Section-Wise).
 * Accepts either a stored `backupId` (SHA-256 verified) OR an uploaded JSON bundle.
 * Strictly blocks cross-tenant restores (`bundle.tenantId !== ctx.tenantId`).
 */
export async function POST(request: NextRequest) {
  try {
    const ctx = await requirePermission('settings:write');
    const parsed = RestoreRequestSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json(
        { error: 'Type RESTORE to confirm and provide either a backupId or an uploaded backup bundle.' },
        { status: 400 }
      );
    }

    if (!parsed.data.backupId && !parsed.data.uploadedBundle) {
      return NextResponse.json({ error: 'Select a stored backup or upload a JSON backup file.' }, { status: 400 });
    }

    const admin = createServiceClient();

    if (parsed.data.backupId) {
      const result = await restoreFromStoredBackup({
        admin,
        backupId: parsed.data.backupId,
        actorUserId: ctx.userId,
        actorPlatformRole: null,
        expectedTenantId: ctx.tenantId,
        expectedLegacyAccountId: ctx.legacyAccountId,
        selectedSections: parsed.data.selectedSections,
      });
      return NextResponse.json({ ok: true, ...result });
    }

    const bundle = parsed.data.uploadedBundle as unknown as BackupBundle;
    if (!bundle || bundle.scope !== 'tenant' || !bundle.tenantData || !bundle.tenantId) {
      return NextResponse.json({ error: 'Uploaded file is not a valid BizVoxa tenant backup bundle.' }, { status: 400 });
    }

    const result = await restoreFromBundleObject({
      admin,
      bundle,
      expectedTenantId: ctx.tenantId,
      expectedLegacyAccountId: ctx.legacyAccountId,
      selectedSections: parsed.data.selectedSections,
      actorUserId: ctx.userId,
      actorPlatformRole: null,
    });

    return NextResponse.json({ ok: true, ...result });
  } catch (err) {
    if (err instanceof Error && !('status' in err)) {
      const status = /mismatch|different company|Forbidden|cross-tenant|cross-account/i.test(err.message) ? 403 : 400;
      return NextResponse.json({ error: err.message }, { status });
    }
    return toErrorResponse(err);
  }
}
