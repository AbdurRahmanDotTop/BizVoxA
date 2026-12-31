/**
 * Complete Company-Wise & Platform-Wide Backup / Export / Restore Engine.
 *
 * Security & Isolation Guarantees:
 * - Every tenant backup strictly filters by `.eq('tenant_id', tenantId)` — ZERO
 *   cross-tenant data mixing.
 * - Platform-wide backups partition each company inside its own keyed slot
 *   `tenantsById[tenantId]` plus a separate `platform` namespace.
 * - Plaintext credentials & encrypted secret columns (`access_token_enc`,
 *   `verify_token_enc`, `key_secret_enc`, `webhook_secret_enc`, `private_key_enc`)
 *   are explicitly EXCLUDED so downloaded backup files never leak secret keys.
 * - Every generated backup is sealed with a SHA-256 checksum verified prior to restore.
 */

import crypto from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';

export const BACKUP_BUCKET = 'platform-backups';

/**
 * Tenant-scoped tables & explicit non-secret projections.
 * Tables with secret columns only project safe metadata columns.
 */
export const TENANT_BACKUP_SPECS: ReadonlyArray<{ table: string; columns: string }> = [
  { table: 'workspaces', columns: '*' },
  { table: 'tenant_settings', columns: '*' },
  { table: 'tenant_memberships', columns: '*' },
  { table: 'subscriptions', columns: '*' },
  { table: 'usage_counters', columns: '*' },
  { table: 'onboarding_steps', columns: '*' },
  { table: 'consent_records', columns: '*' },
  { table: 'audit_logs', columns: '*' },
  {
    table: 'wa_connections',
    columns: 'id,tenant_id,workspace_id,waba_id,phone_number_id,display_phone_number,verified_name,onboarding_mode,is_coexistence,status,quality_rating,messaging_tier,webhook_subscribed_at,last_health_check_at,last_error_code,created_at,updated_at',
  },
  { table: 'service_categories', columns: '*' },
  { table: 'locations', columns: '*' },
  { table: 'booking_services', columns: '*' },
  { table: 'staff_members', columns: '*' },
  { table: 'resources', columns: '*' },
  { table: 'availability_rules', columns: '*' },
  { table: 'availability_exceptions', columns: '*' },
  { table: 'bookings', columns: '*' },
  { table: 'booking_events', columns: '*' },
  { table: 'booking_reminders', columns: '*' },
  { table: 'wa_flow_definitions', columns: '*' },
  { table: 'wa_flow_submissions', columns: '*' },
  {
    table: 'payment_provider_connections',
    columns: 'id,tenant_id,provider,environment,display_label,is_active,created_at,updated_at',
  },
  { table: 'payment_intents', columns: '*' },
  { table: 'payment_links', columns: '*' },
  { table: 'payment_qr_codes', columns: '*' },
  { table: 'payment_transactions', columns: '*' },
  { table: 'refunds', columns: '*' },
  { table: 'offline_payment_records', columns: '*' },
  { table: 'reconciliation_events', columns: '*' },
  { table: 'tenant_tax_profiles', columns: '*' },
  { table: 'invoice_sequences', columns: '*' },
  { table: 'invoices', columns: '*' },
  { table: 'credit_notes', columns: '*' },
  { table: 'catalogues', columns: '*' },
  { table: 'products', columns: '*' },
  { table: 'product_variants', columns: '*' },
  { table: 'orders', columns: '*' },
  { table: 'inventory_reservations', columns: '*' },
  { table: 'agency_client_links', columns: '*' },
  {
    table: 'channel_connections',
    columns: 'id,tenant_id,channel,status,created_at',
  },
  { table: 'call_logs', columns: '*' },
  { table: 'platform_invoices', columns: '*' },
  { table: 'platform_payments', columns: '*' },
];

export const PLATFORM_TABLES: readonly string[] = [
  'plans',
  'plan_features',
  'coupons',
  'feature_flags',
  'cms_entries',
  'platform_settings',
  'tracking_tags',
  'public_inquiries',
  'platform_role_assignments',
  'support_sessions',
  'backup_schedules',
];

const MEDIA_BUCKETS = ['avatars', 'chat-media', 'flow-media'] as const;

export interface MediaManifestEntry {
  bucket: string;
  path: string;
  size: number | null;
  mimeType: string | null;
  updatedAt: string | null;
}

export interface TenantBackupSlice {
  tenant: Record<string, unknown>;
  tables: Record<string, Array<Record<string, unknown>>>;
  mediaManifest: MediaManifestEntry[];
}

export interface BackupBundle {
  schemaVersion: '1.0';
  backupId: string;
  scope: 'tenant' | 'platform';
  generatedAt: string;
  excludeSecrets: true;
  tenantId: string | null;
  tenantSlug: string | null;
  tenantData?: TenantBackupSlice;
  platformData?: Record<string, Array<Record<string, unknown>>>;
  tenantsById?: Record<string, TenantBackupSlice>;
  stats: {
    recordCount: number;
    mediaManifestCount: number;
    includedTables: string[];
  };
}

export function sha256Hex(bufferOrString: Buffer | string): string {
  return crypto.createHash('sha256').update(bufferOrString).digest('hex');
}

export function computeNextRunIso(cadence: 'daily' | 'weekly' | 'monthly', hourUtc: number, from = new Date()): string {
  const next = new Date(from);
  next.setUTCHours(hourUtc, 0, 0, 0);
  if (cadence === 'daily') {
    next.setUTCDate(next.getUTCDate() + 1);
  } else if (cadence === 'weekly') {
    next.setUTCDate(next.getUTCDate() + 7);
  } else {
    next.setUTCMonth(next.getUTCMonth() + 1);
  }
  return next.toISOString();
}

async function listMediaManifest(admin: SupabaseClient, prefixFilter?: string): Promise<MediaManifestEntry[]> {
  const manifest: MediaManifestEntry[] = [];
  for (const bucket of MEDIA_BUCKETS) {
    try {
      const { data: items, error } = await admin.storage
        .from(bucket)
        .list(prefixFilter ?? '', { limit: 500 });
      if (error || !items) continue;
      for (const item of items) {
        if (!item.name) continue;
        manifest.push({
          bucket,
          path: prefixFilter ? `${prefixFilter}/${item.name}` : item.name,
          size: typeof item.metadata?.size === 'number' ? item.metadata.size : null,
          mimeType: typeof item.metadata?.mimetype === 'string' ? item.metadata.mimetype : null,
          updatedAt: item.updated_at ?? null,
        });
      }
    } catch {
      // Missing/empty bucket should never fail database backup
    }
  }
  return manifest;
}

export async function collectTenantSlice(
  admin: SupabaseClient,
  tenantRow: Record<string, unknown>
): Promise<{ slice: TenantBackupSlice; recordCount: number; includedTables: string[] }> {
  const tenantId = String(tenantRow.id);
  const legacyAccountId =
    typeof tenantRow.legacy_account_id === 'string' ? tenantRow.legacy_account_id : null;

  const tables: Record<string, Array<Record<string, unknown>>> = {};
  const includedTables: string[] = ['tenants'];
  let recordCount = 1; // the tenant row itself

  // Fetch all tenant-scoped tables in parallel for fast company & platform backups
  const results = await Promise.all(
    TENANT_BACKUP_SPECS.map(async (spec) => {
      const filterCol = spec.table === 'agency_client_links' ? 'agency_tenant_id' : 'tenant_id';
      const { data, error } = await admin
        .from(spec.table)
        .select(spec.columns)
        .eq(filterCol, tenantId);
      return { table: spec.table, data, error };
    })
  );

  for (const res of results) {
    if (res.error || !res.data) continue;
    const rows = res.data as unknown as Array<Record<string, unknown>>;
    tables[res.table] = rows;
    includedTables.push(res.table);
    recordCount += rows.length;
  }

  // Pull immutable order_items belonging strictly to this tenant's orders
  const orderIds = (tables.orders ?? []).map((o) => String(o.id)).filter(Boolean);
  if (orderIds.length > 0) {
    const { data: orderItems } = await admin
      .from('order_items')
      .select('*')
      .in('order_id', orderIds);
    if (orderItems) {
      tables.order_items = orderItems as Array<Record<string, unknown>>;
      includedTables.push('order_items');
      recordCount += orderItems.length;
    }
  }

  // Include legacy WACRM account-scoped records when bridged
  if (legacyAccountId) {
    for (const legacyTable of ['contacts', 'conversations', 'messages', 'deals', 'pipelines', 'broadcasts', 'automations', 'flows']) {
      const { data, error } = await admin
        .from(legacyTable)
        .select('*')
        .eq('account_id', legacyAccountId);
      if (!error && data) {
        tables[`legacy_${legacyTable}`] = data as Array<Record<string, unknown>>;
        includedTables.push(`legacy_${legacyTable}`);
        recordCount += data.length;
      }
    }
  }

  const mediaManifest = await listMediaManifest(admin, legacyAccountId ?? tenantId);

  return {
    slice: {
      tenant: tenantRow,
      tables,
      mediaManifest,
    },
    recordCount,
    includedTables,
  };
}

export async function generateAndStoreBackup(params: {
  admin: SupabaseClient;
  scope: 'tenant' | 'platform';
  tenantId?: string | null;
  backupKind: 'manual' | 'scheduled';
  actorUserId: string | null;
}): Promise<{ backupId: string; record: Record<string, unknown> }> {
  const backupId = crypto.randomUUID();
  const startedAt = new Date().toISOString();

  let tenantSlugSnapshot: string | null = null;
  if (params.scope === 'tenant') {
    if (!params.tenantId) throw new Error('tenantId is required for tenant-scoped backup');
    const { data: tenantRow, error } = await params.admin
      .from('tenants')
      .select('*')
      .eq('id', params.tenantId)
      .maybeSingle();
    if (error || !tenantRow) throw new Error('Tenant not found for backup');
    tenantSlugSnapshot = String(tenantRow.slug);
  }

  const storagePath =
    params.scope === 'tenant'
      ? `tenants/${params.tenantId}/${backupId}.json`
      : `platform/${backupId}.json`;

  // Insert pending record first for audit traceability
  await params.admin.from('tenant_backups').insert({
    id: backupId,
    scope: params.scope,
    tenant_id: params.scope === 'tenant' ? params.tenantId : null,
    tenant_slug_snapshot: tenantSlugSnapshot,
    backup_kind: params.backupKind,
    status: 'pending',
    format: 'json_bundle',
    storage_bucket: BACKUP_BUCKET,
    storage_path: storagePath,
    exclude_secrets: true,
    created_by: params.actorUserId,
    created_at: startedAt,
  });

  try {
    let bundle: BackupBundle;
    if (params.scope === 'tenant') {
      const { data: tenantRow } = await params.admin
        .from('tenants')
        .select('*')
        .eq('id', params.tenantId!)
        .single();
      const collected = await collectTenantSlice(params.admin, tenantRow as Record<string, unknown>);
      bundle = {
        schemaVersion: '1.0',
        backupId,
        scope: 'tenant',
        generatedAt: startedAt,
        excludeSecrets: true,
        tenantId: params.tenantId!,
        tenantSlug: tenantSlugSnapshot,
        tenantData: collected.slice,
        stats: {
          recordCount: collected.recordCount,
          mediaManifestCount: collected.slice.mediaManifest.length,
          includedTables: collected.includedTables,
        },
      };
    } else {
      const { data: allTenants } = await params.admin.from('tenants').select('*').order('created_at', { ascending: true });
      const tenantsById: Record<string, TenantBackupSlice> = {};
      const includedSet = new Set<string>();
      let totalRecords = 0;
      let totalMedia = 0;

      for (const t of (allTenants ?? []) as Array<Record<string, unknown>>) {
        const collected = await collectTenantSlice(params.admin, t);
        tenantsById[String(t.id)] = collected.slice;
        totalRecords += collected.recordCount;
        totalMedia += collected.slice.mediaManifest.length;
        for (const tbl of collected.includedTables) includedSet.add(tbl);
      }

      const platformData: Record<string, Array<Record<string, unknown>>> = {};
      for (const tbl of PLATFORM_TABLES) {
        const { data, error } = await params.admin.from(tbl).select('*');
        if (!error && data) {
          platformData[tbl] = data as Array<Record<string, unknown>>;
          includedSet.add(tbl);
          totalRecords += data.length;
        }
      }

      bundle = {
        schemaVersion: '1.0',
        backupId,
        scope: 'platform',
        generatedAt: startedAt,
        excludeSecrets: true,
        tenantId: null,
        tenantSlug: null,
        platformData,
        tenantsById,
        stats: {
          recordCount: totalRecords,
          mediaManifestCount: totalMedia,
          includedTables: Array.from(includedSet),
        },
      };
    }

    const payloadBytes = Buffer.from(JSON.stringify(bundle, null, 2), 'utf8');
    const checksum = sha256Hex(payloadBytes);

    const { error: uploadErr } = await params.admin.storage
      .from(BACKUP_BUCKET)
      .upload(storagePath, payloadBytes, {
        contentType: 'application/json',
        upsert: false,
      });

    if (uploadErr) {
      throw new Error(`Storage upload failed: ${uploadErr.message}`);
    }

    const completedAt = new Date().toISOString();
    const { data: updated, error: updateErr } = await params.admin
      .from('tenant_backups')
      .update({
        status: 'completed',
        record_count: bundle.stats.recordCount,
        media_manifest_count: bundle.stats.mediaManifestCount,
        size_bytes: payloadBytes.byteLength,
        sha256_checksum: checksum,
        included_tables: bundle.stats.includedTables,
        completed_at: completedAt,
      })
      .eq('id', backupId)
      .select('*')
      .single();

    if (updateErr || !updated) {
      throw new Error('Could not finalize backup metadata');
    }

    await params.admin.from('audit_logs').insert({
      tenant_id: params.scope === 'tenant' ? params.tenantId : null,
      actor_user_id: params.actorUserId,
      actor_platform_role: 'super_admin',
      action: params.scope === 'tenant' ? 'backup.tenant_created' : 'backup.platform_created',
      target_type: 'tenant_backup',
      target_id: backupId,
      metadata: {
        kind: params.backupKind,
        record_count: bundle.stats.recordCount,
        size_bytes: payloadBytes.byteLength,
        sha256: checksum,
      },
    });

    return { backupId, record: updated as Record<string, unknown> };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Backup failed';
    await params.admin
      .from('tenant_backups')
      .update({ status: 'failed', error_message: message })
      .eq('id', backupId);
    throw err;
  }
}

const RESTORABLE_TENANT_TABLES: ReadonlyArray<string> = [
  'workspaces',
  'tenant_settings',
  'tenant_memberships',
  'subscriptions',
  'service_categories',
  'locations',
  'booking_services',
  'staff_members',
  'resources',
  'availability_rules',
  'bookings',
  'catalogues',
  'products',
  'product_variants',
  'orders',
  'order_items',
  'invoices',
];

async function restoreSlice(
  admin: SupabaseClient,
  slice: TenantBackupSlice,
  expectedTenantId: string
): Promise<number> {
  if (String(slice.tenant.id) !== expectedTenantId) {
    throw new Error('Backup tenant ID mismatch — refusing cross-tenant restore.');
  }

  let restoredRows = 0;
  await admin.from('tenants').upsert(slice.tenant, { onConflict: 'id' });
  restoredRows += 1;

  for (const tbl of RESTORABLE_TENANT_TABLES) {
    const rows = slice.tables[tbl];
    if (!rows || rows.length === 0) continue;
    // Enforce strict tenant isolation for every row carrying tenant_id
    for (const row of rows) {
      if ('tenant_id' in row && row.tenant_id !== expectedTenantId) {
        throw new Error(`Cross-tenant row detected in table "${tbl}" — restore aborted.`);
      }
    }
    const { error } = await admin.from(tbl).upsert(rows, { onConflict: 'id' });
    if (!error) restoredRows += rows.length;
  }
  return restoredRows;
}

export async function restoreFromStoredBackup(params: {
  admin: SupabaseClient;
  backupId: string;
  actorUserId: string;
}): Promise<{ restoredRows: number; scope: 'tenant' | 'platform' }> {
  const { data: meta, error: metaErr } = await params.admin
    .from('tenant_backups')
    .select('*')
    .eq('id', params.backupId)
    .maybeSingle();

  if (metaErr || !meta) throw new Error('Backup record not found');
  if (!meta.storage_path || !meta.sha256_checksum) {
    throw new Error('Backup file or checksum is missing');
  }

  const { data: fileBlob, error: dlErr } = await params.admin.storage
    .from(meta.storage_bucket || BACKUP_BUCKET)
    .download(meta.storage_path);
  if (dlErr || !fileBlob) {
    throw new Error(`Could not download backup archive: ${dlErr?.message ?? 'missing'}`);
  }

  const buf = Buffer.from(await fileBlob.arrayBuffer());
  const actualHash = sha256Hex(buf);
  if (actualHash !== meta.sha256_checksum) {
    throw new Error('Backup integrity check FAILED (SHA-256 mismatch) — restore aborted.');
  }

  const bundle = JSON.parse(buf.toString('utf8')) as BackupBundle;
  let restoredRows = 0;

  if (bundle.scope === 'tenant') {
    if (!bundle.tenantData || !bundle.tenantId) {
      throw new Error('Malformed tenant backup bundle');
    }
    restoredRows = await restoreSlice(params.admin, bundle.tenantData, bundle.tenantId);
  } else {
    if (bundle.platformData) {
      for (const tbl of ['plans', 'feature_flags', 'platform_settings', 'tracking_tags']) {
        const rows = bundle.platformData[tbl];
        if (!rows || rows.length === 0) continue;
        const onConflict = tbl === 'feature_flags' || tbl === 'platform_settings' ? 'key' : 'id';
        const { error } = await adminUpsert(params.admin, tbl, rows, onConflict);
        if (!error) restoredRows += rows.length;
      }
    }
    if (bundle.tenantsById) {
      for (const [tId, slice] of Object.entries(bundle.tenantsById)) {
        restoredRows += await restoreSlice(params.admin, slice, tId);
      }
    }
  }

  const nowIso = new Date().toISOString();
  await params.admin
    .from('tenant_backups')
    .update({ status: 'restored', restored_at: nowIso, restored_by: params.actorUserId })
    .eq('id', params.backupId);

  await params.admin.from('audit_logs').insert({
    tenant_id: meta.scope === 'tenant' ? meta.tenant_id : null,
    actor_user_id: params.actorUserId,
    actor_platform_role: 'super_admin',
    action: 'backup.restored',
    target_type: 'tenant_backup',
    target_id: params.backupId,
    metadata: {
      scope: meta.scope,
      restored_rows: restoredRows,
      sha256_verified: true,
    },
  });

  return { restoredRows, scope: bundle.scope };
}

async function adminUpsert(
  admin: SupabaseClient,
  table: string,
  rows: Array<Record<string, unknown>>,
  onConflict: string
) {
  return admin.from(table).upsert(rows, { onConflict });
}
