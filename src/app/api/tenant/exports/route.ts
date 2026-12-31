import crypto from 'node:crypto';
import { NextResponse, type NextRequest } from 'next/server';
import { requirePermission } from '@/lib/tenancy/context';
import { toErrorResponse } from '@/lib/auth/account';
import { createServiceClient } from '@/lib/supabase/service';
import {
  ALL_BACKUP_SECTION_KEYS,
  buildBackupXlsxBytes,
  buildBackupZipBytes,
  collectTenantSlice,
  type BackupBundle,
  type BackupSectionKey,
} from '@/lib/admin/backup-engine';

/**
 * Instant Complete (or Section-Wise) Company Data Export.
 * Supports: `zip` (multi-file package w/ section JSONs + contacts CSV + manifest),
 * `xlsx` (multi-sheet Excel workbook), and `json` (full restorable bundle).
 * Strictly isolated to `ctx.tenantId` & excludes all secrets/tokens.
 */
export async function GET(request: NextRequest) {
  try {
    const ctx = await requirePermission('settings:write');
    const format = (request.nextUrl.searchParams.get('format') ?? 'zip').toLowerCase();
    if (!['zip', 'xlsx', 'json'].includes(format)) {
      return NextResponse.json({ error: 'Format must be zip, xlsx, or json.' }, { status: 400 });
    }

    const rawSections = (request.nextUrl.searchParams.get('sections') ?? '').trim();
    const validSet = new Set<string>(ALL_BACKUP_SECTION_KEYS);
    const selectedSections = rawSections
      ? (rawSections.split(',').map((s) => s.trim()).filter((s) => validSet.has(s)) as BackupSectionKey[])
      : [...ALL_BACKUP_SECTION_KEYS];

    if (selectedSections.length === 0) {
      return NextResponse.json({ error: 'Select at least one valid data section to export.' }, { status: 400 });
    }

    const admin = createServiceClient();
    const { data: tenantRow, error: tErr } = await admin
      .from('tenants')
      .select('*')
      .eq('id', ctx.tenantId)
      .maybeSingle();

    if (tErr || !tenantRow) {
      return NextResponse.json({ error: 'Workspace not found.' }, { status: 404 });
    }

    const collected = await collectTenantSlice(admin, tenantRow as Record<string, unknown>, selectedSections);
    const bundle: BackupBundle = {
      schemaVersion: '1.1',
      backupId: `export-${crypto.randomUUID().slice(0, 8)}`,
      scope: 'tenant',
      generatedAt: new Date().toISOString(),
      excludeSecrets: true,
      tenantId: ctx.tenantId,
      tenantSlug: String(tenantRow.slug ?? ctx.tenantId),
      selectedSections,
      tenantData: collected.slice,
      stats: {
        recordCount: collected.recordCount,
        mediaManifestCount: collected.slice.mediaManifest.length,
        includedTables: collected.includedTables,
        sectionCounts: collected.sectionCounts,
      },
    };

    await admin.from('audit_logs').insert({
      tenant_id: ctx.tenantId,
      actor_user_id: ctx.userId,
      action: 'data.exported',
      target_type: 'tenant_export',
      target_id: ctx.tenantId,
      metadata: {
        format,
        sections: selectedSections,
        record_count: bundle.stats.recordCount,
      },
    });

    const stamp = new Date().toISOString().slice(0, 10);
    const slug = String(tenantRow.slug ?? 'company').replace(/[^a-zA-Z0-9_-]/g, '_');

    if (format === 'json') {
      return new NextResponse(JSON.stringify(bundle, null, 2), {
        status: 200,
        headers: {
          'content-type': 'application/json; charset=utf-8',
          'content-disposition': `attachment; filename="BizVoxa-Export-${slug}-${stamp}.json"`,
          'x-content-type-options': 'nosniff',
          'cache-control': 'no-store',
        },
      });
    }

    if (format === 'xlsx') {
      const xlsx = buildBackupXlsxBytes(bundle);
      return new NextResponse(Buffer.from(xlsx), {
        status: 200,
        headers: {
          'content-type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          'content-disposition': `attachment; filename="BizVoxa-Export-${slug}-${stamp}.xlsx"`,
          'x-content-type-options': 'nosniff',
          'cache-control': 'no-store',
        },
      });
    }

    const zip = buildBackupZipBytes(bundle);
    return new NextResponse(Buffer.from(zip), {
      status: 200,
      headers: {
        'content-type': 'application/zip',
        'content-disposition': `attachment; filename="BizVoxa-Export-${slug}-${stamp}.zip"`,
        'x-content-type-options': 'nosniff',
        'cache-control': 'no-store',
      },
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}
