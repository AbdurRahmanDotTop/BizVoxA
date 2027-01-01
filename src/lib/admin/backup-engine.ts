/**
 * Complete Company-Wise & Platform-Wide Backup / Export / Restore Engine.
 * Reused identically by BOTH Super Admin (`/api/admin/backups/*`) AND
 * Tenant Self-Service (`/api/tenant/backups/*`, `/api/tenant/exports`).
 *
 * Security & Isolation Guarantees:
 * - Every tenant backup strictly filters by `.eq('tenant_id', tenantId)` /
 *   `.eq('account_id', legacyAccountId)` — ZERO cross-tenant data mixing.
 * - Platform-wide backups partition each company inside its own keyed slot
 *   `tenantsById[tenantId]` plus a separate `platform` namespace.
 * - Plaintext credentials & encrypted secret columns (`access_token_enc`,
 *   `verify_token_enc`, `key_secret_enc`, `webhook_secret_enc`, `private_key_enc`)
 *   are explicitly EXCLUDED so downloaded backup files never leak secret keys.
 * - Every generated backup is sealed with a SHA-256 checksum verified prior to restore.
 * - Supports BOTH Full Backup AND Section-Wise Backup / Selective Restore while
 *   preserving parent→child FK integrity and preventing duplicate rows (`upsert`).
 */

import crypto from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { buildUtf8CsvBytes, buildXlsxWorkbook, buildZipArchive, type XlsxSheet } from '@/lib/export/formats';

export const BACKUP_BUCKET = 'platform-backups';

export type BackupSectionKey =
  | 'contacts_crm'
  | 'conversations_messages'
  | 'deals_pipelines'
  | 'automations_flows_broadcasts'
  | 'bookings_resources'
  | 'commerce_orders'
  | 'payments_billing_invoices'
  | 'users_teams_settings'
  | 'media_files';

export interface BackupSectionSpec {
  key: BackupSectionKey;
  label: string;
  description: string;
  tenantTables: readonly string[];
  legacyTables: readonly string[];
  includeMedia?: boolean;
}

export const BACKUP_SECTIONS: readonly BackupSectionSpec[] = [
  {
    key: 'contacts_crm',
    label: 'Contacts, Tags, Notes & Custom Fields',
    description: 'Contacts, opt-in status, tags, custom fields, custom values, contact notes, and CRM tasks.',
    tenantTables: [],
    legacyTables: ['tags', 'contacts', 'contact_tags', 'custom_fields', 'contact_custom_values', 'contact_notes', 'tasks'],
  },
  {
    key: 'conversations_messages',
    label: 'Conversations, Messages & Templates',
    description: 'Shared inbox conversations, message logs, quick replies, and WhatsApp message templates.',
    tenantTables: [],
    legacyTables: ['conversations', 'messages', 'quick_replies', 'message_templates'],
  },
  {
    key: 'deals_pipelines',
    label: 'Deals & Sales Pipelines',
    description: 'Pipelines, stages, and sales deals with linked contact references.',
    tenantTables: [],
    legacyTables: ['pipelines', 'pipeline_stages', 'deals'],
  },
  {
    key: 'automations_flows_broadcasts',
    label: 'Automations, Flows & Broadcasts',
    description: 'Visual chatbot automations, Meta WhatsApp Flows, flow submissions, and broadcast campaigns.',
    tenantTables: ['wa_flow_definitions', 'wa_flow_submissions'],
    legacyTables: ['automations', 'flows', 'broadcasts'],
  },
  {
    key: 'bookings_resources',
    label: 'Appointments, Services & Seats',
    description: 'Service categories, locations, services, staff, seats/resources, schedules, holidays, and bookings.',
    tenantTables: [
      'service_categories',
      'locations',
      'booking_services',
      'staff_members',
      'resources',
      'availability_rules',
      'availability_exceptions',
      'bookings',
      'booking_events',
      'booking_reminders',
    ],
    legacyTables: [],
  },
  {
    key: 'commerce_orders',
    label: 'Catalogue, Products & Orders',
    description: 'Catalogues, products, variants, orders, immutable order items, events, and inventory reservations.',
    tenantTables: ['catalogues', 'products', 'product_variants', 'orders', 'order_items', 'order_events', 'inventory_reservations', 'wa_commerce_sessions'],
    legacyTables: [],
  },
  {
    key: 'payments_billing_invoices',
    label: 'Payments, Invoices & Billing History',
    description: 'Gateway metadata (zero secrets!), payment links/intents, offline records, refunds, tax profiles, GST invoices, and platform billing records.',
    tenantTables: [
      'payment_provider_connections',
      'payment_intents',
      'payment_links',
      'payment_qr_codes',
      'payment_transactions',
      'refunds',
      'offline_payment_records',
      'reconciliation_events',
      'tenant_tax_profiles',
      'invoice_sequences',
      'invoices',
      'credit_notes',
      'platform_invoices',
      'platform_payments',
    ],
    legacyTables: [],
  },
  {
    key: 'users_teams_settings',
    label: 'Company Profile, Team, Settings & Audit Logs',
    description: 'Workspaces, memberships, subscriptions, usage counters, consent records, WhatsApp metadata (zero tokens), and audit logs.',
    tenantTables: [
      'workspaces',
      'tenant_settings',
      'tenant_memberships',
      'subscriptions',
      'usage_counters',
      'onboarding_steps',
      'consent_records',
      'wa_connections',
      'agency_client_links',
      'channel_connections',
      'call_logs',
      'audit_logs',
    ],
    legacyTables: ['profiles'],
  },
  {
    key: 'media_files',
    label: 'Uploaded Files & Media Manifest',
    description: 'Inventory of uploaded avatars, chat media, flow assets, and scoped payment media paths.',
    tenantTables: [],
    legacyTables: [],
    includeMedia: true,
  },
] as const;

export const ALL_BACKUP_SECTION_KEYS: readonly BackupSectionKey[] = BACKUP_SECTIONS.map((s) => s.key);

/**
 * Tenant-scoped tables & explicit non-secret projections.
 * Tables with secret columns ONLY project safe metadata columns.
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
    columns: 'id,tenant_id,provider,environment,display_label,is_active,health_status,created_at,updated_at',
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
  { table: 'contact_forms', columns: '*' },
  { table: 'contact_form_submissions', columns: '*' },
  { table: 'platform_invoices', columns: '*' },
  { table: 'platform_payments', columns: '*' },
];

export const LEGACY_ACCOUNT_TABLES: readonly string[] = [
  'profiles',
  'tags',
  'contacts',
  'custom_fields',
  'tasks',
  'conversations',
  'messages',
  'quick_replies',
  'message_templates',
  'pipelines',
  'deals',
  'broadcasts',
  'automations',
  'flows',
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
  schemaVersion: '1.0' | '1.1';
  backupId: string;
  scope: 'tenant' | 'platform';
  generatedAt: string;
  excludeSecrets: true;
  tenantId: string | null;
  tenantSlug: string | null;
  selectedSections?: BackupSectionKey[];
  tenantData?: TenantBackupSlice;
  platformData?: Record<string, Array<Record<string, unknown>>>;
  tenantsById?: Record<string, TenantBackupSlice>;
  stats: {
    recordCount: number;
    mediaManifestCount: number;
    includedTables: string[];
    sectionCounts?: Record<string, number>;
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

function resolveSectionFilters(selectedSections?: readonly BackupSectionKey[]): {
  activeKeys: BackupSectionKey[];
  allowedTenantTables: Set<string>;
  allowedLegacyTables: Set<string>;
  includeMedia: boolean;
} {
  const activeSpecs =
    selectedSections && selectedSections.length > 0
      ? BACKUP_SECTIONS.filter((s) => selectedSections.includes(s.key))
      : [...BACKUP_SECTIONS];

  const allowedTenantTables = new Set<string>();
  const allowedLegacyTables = new Set<string>();
  let includeMedia = false;

  for (const spec of activeSpecs) {
    for (const t of spec.tenantTables) allowedTenantTables.add(t);
    for (const t of spec.legacyTables) allowedLegacyTables.add(t);
    if (spec.includeMedia) includeMedia = true;
  }

  return {
    activeKeys: activeSpecs.map((s) => s.key),
    allowedTenantTables,
    allowedLegacyTables,
    includeMedia,
  };
}

async function listMediaManifest(admin: SupabaseClient, tenantId: string, legacyAccountId: string | null): Promise<MediaManifestEntry[]> {
  const manifest: MediaManifestEntry[] = [];
  const prefix = legacyAccountId ?? tenantId;

  for (const bucket of MEDIA_BUCKETS) {
    try {
      const { data: items, error } = await admin.storage.from(bucket).list(prefix, { limit: 500 });
      if (error || !items) continue;
      for (const item of items) {
        if (!item.name) continue;
        manifest.push({
          bucket,
          path: `${prefix}/${item.name}`,
          size: typeof item.metadata?.size === 'number' ? item.metadata.size : null,
          mimeType: typeof item.metadata?.mimetype === 'string' ? item.metadata.mimetype : null,
          updatedAt: item.updated_at ?? null,
        });
      }
    } catch {
      // Missing/empty bucket should never fail database backup
    }
  }

  for (const pmPrefix of [`activation/${tenantId}/proof`, `tenant/${tenantId}/proof`, `tenant/${tenantId}/qr`]) {
    try {
      const { data: items } = await admin.storage.from('payment-media').list(pmPrefix, { limit: 200 });
      for (const item of items ?? []) {
        if (!item.name) continue;
        manifest.push({
          bucket: 'payment-media',
          path: `${pmPrefix}/${item.name}`,
          size: typeof item.metadata?.size === 'number' ? item.metadata.size : null,
          mimeType: typeof item.metadata?.mimetype === 'string' ? item.metadata.mimetype : null,
          updatedAt: item.updated_at ?? null,
        });
      }
    } catch {
      // ignore missing prefix
    }
  }

  return manifest;
}

export async function collectTenantSlice(
  admin: SupabaseClient,
  tenantRow: Record<string, unknown>,
  selectedSections?: readonly BackupSectionKey[]
): Promise<{
  slice: TenantBackupSlice;
  recordCount: number;
  includedTables: string[];
  sectionCounts: Record<string, number>;
}> {
  const tenantId = String(tenantRow.id);
  const legacyAccountId =
    typeof tenantRow.legacy_account_id === 'string' ? tenantRow.legacy_account_id : null;

  const { allowedTenantTables, allowedLegacyTables, includeMedia } = resolveSectionFilters(selectedSections);

  const tables: Record<string, Array<Record<string, unknown>>> = {};
  const includedTables: string[] = ['tenants'];
  let recordCount = 1;

  // Fetch allowed tenant-scoped tables in parallel
  const specsToRun = TENANT_BACKUP_SPECS.filter((s) => allowedTenantTables.has(s.table));
  const results = await Promise.all(
    specsToRun.map(async (spec) => {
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
  if (allowedTenantTables.has('order_items')) {
    const orderIds = (tables.orders ?? []).map((o) => String(o.id)).filter(Boolean);
    if (orderIds.length > 0) {
      const { data: orderItems } = await admin.from('order_items').select('*').in('order_id', orderIds);
      if (orderItems) {
        tables.order_items = orderItems as Array<Record<string, unknown>>;
        includedTables.push('order_items');
        recordCount += orderItems.length;
      }
    }
  }

  // Include legacy WACRM account-scoped records when bridged
  if (legacyAccountId) {
    const legacyToRun = LEGACY_ACCOUNT_TABLES.filter((t) => allowedLegacyTables.has(t));
    const legacyResults = await Promise.all(
      legacyToRun.map(async (legacyTable) => {
        const { data, error } = await admin
          .from(legacyTable)
          .select('*')
          .eq('account_id', legacyAccountId);
        return { legacyTable, data, error };
      })
    );
    for (const r of legacyResults) {
      if (!r.error && r.data) {
        tables[`legacy_${r.legacyTable}`] = r.data as Array<Record<string, unknown>>;
        includedTables.push(`legacy_${r.legacyTable}`);
        recordCount += r.data.length;
      }
    }

    // Contact-scoped child tables linked through contacts owned by THIS account
    const contactRows = tables.legacy_contacts ?? [];
    const contactIds = contactRows.map((c) => String(c.id)).filter(Boolean);
    if (contactIds.length > 0) {
      const childTasks: Array<Promise<{ key: string; rows: Array<Record<string, unknown>> }>> = [];
      for (const childTable of ['contact_tags', 'contact_custom_values', 'contact_notes'] as const) {
        if (!allowedLegacyTables.has(childTable)) continue;
        childTasks.push(
          (async () => {
            const collected: Array<Record<string, unknown>> = [];
            for (let i = 0; i < contactIds.length; i += 200) {
              const slice = contactIds.slice(i, i + 200);
              const { data } = await admin.from(childTable).select('*').in('contact_id', slice);
              if (data) collected.push(...(data as Array<Record<string, unknown>>));
            }
            return { key: `legacy_${childTable}`, rows: collected };
          })()
        );
      }
      const childRes = await Promise.all(childTasks);
      for (const c of childRes) {
        tables[c.key] = c.rows;
        includedTables.push(c.key);
        recordCount += c.rows.length;
      }
    }

    // Pipeline stages linked strictly through pipelines owned by THIS account
    if (allowedLegacyTables.has('pipeline_stages')) {
      const pipeIds = (tables.legacy_pipelines ?? []).map((p) => String(p.id)).filter(Boolean);
      if (pipeIds.length > 0) {
        const { data: stages } = await admin.from('pipeline_stages').select('*').in('pipeline_id', pipeIds);
        if (stages) {
          tables.legacy_pipeline_stages = stages as Array<Record<string, unknown>>;
          includedTables.push('legacy_pipeline_stages');
          recordCount += stages.length;
        }
      }
    }
  }

  const mediaManifest = includeMedia ? await listMediaManifest(admin, tenantId, legacyAccountId) : [];

  const sectionCounts: Record<string, number> = {};
  for (const spec of BACKUP_SECTIONS) {
    let cnt = spec.includeMedia ? mediaManifest.length : 0;
    for (const t of spec.tenantTables) cnt += tables[t]?.length ?? 0;
    for (const lt of spec.legacyTables) cnt += tables[`legacy_${lt}`]?.length ?? 0;
    sectionCounts[spec.key] = cnt;
  }

  return {
    slice: {
      tenant: tenantRow,
      tables,
      mediaManifest,
    },
    recordCount,
    includedTables,
    sectionCounts,
  };
}

export async function generateAndStoreBackup(params: {
  admin: SupabaseClient;
  scope: 'tenant' | 'platform';
  tenantId?: string | null;
  backupKind: 'manual' | 'scheduled';
  actorUserId: string | null;
  actorPlatformRole?: 'super_admin' | null;
  selectedSections?: readonly BackupSectionKey[];
}): Promise<{ backupId: string; record: Record<string, unknown>; bundle: BackupBundle }> {
  const backupId = crypto.randomUUID();
  const startedAt = new Date().toISOString();
  const isPartial = Boolean(params.selectedSections && params.selectedSections.length > 0 && params.selectedSections.length < BACKUP_SECTIONS.length);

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

  await params.admin.from('tenant_backups').insert({
    id: backupId,
    scope: params.scope,
    tenant_id: params.scope === 'tenant' ? params.tenantId : null,
    tenant_slug_snapshot: tenantSlugSnapshot,
    backup_kind: params.backupKind,
    status: 'pending',
    format: isPartial ? 'json_section_bundle' : 'json_bundle',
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
      const activeKeys = resolveSectionFilters(params.selectedSections).activeKeys;
      const collected = await collectTenantSlice(
        params.admin,
        tenantRow as Record<string, unknown>,
        activeKeys
      );
      bundle = {
        schemaVersion: '1.1',
        backupId,
        scope: 'tenant',
        generatedAt: startedAt,
        excludeSecrets: true,
        tenantId: params.tenantId!,
        tenantSlug: tenantSlugSnapshot,
        selectedSections: activeKeys,
        tenantData: collected.slice,
        stats: {
          recordCount: collected.recordCount,
          mediaManifestCount: collected.slice.mediaManifest.length,
          includedTables: collected.includedTables,
          sectionCounts: collected.sectionCounts,
        },
      };
    } else {
      const activeKeys = resolveSectionFilters(params.selectedSections).activeKeys;
      const { data: allTenants } = await params.admin.from('tenants').select('*').order('created_at', { ascending: true });
      const tenantsById: Record<string, TenantBackupSlice> = {};
      const includedSet = new Set<string>();
      const sectionTotals: Record<string, number> = {};
      let totalRecords = 0;
      let totalMedia = 0;

      for (const t of (allTenants ?? []) as Array<Record<string, unknown>>) {
        const collected = await collectTenantSlice(params.admin, t, activeKeys);
        tenantsById[String(t.id)] = collected.slice;
        totalRecords += collected.recordCount;
        totalMedia += collected.slice.mediaManifest.length;
        for (const tbl of collected.includedTables) includedSet.add(tbl);
        for (const [sk, cnt] of Object.entries(collected.sectionCounts)) {
          sectionTotals[sk] = (sectionTotals[sk] ?? 0) + cnt;
        }
      }

      const platformData: Record<string, Array<Record<string, unknown>>> = {};
      if (!isPartial) {
        for (const tbl of PLATFORM_TABLES) {
          const { data, error } = await params.admin.from(tbl).select('*');
          if (!error && data) {
            platformData[tbl] = data as Array<Record<string, unknown>>;
            includedSet.add(tbl);
            totalRecords += data.length;
          }
        }
      }

      bundle = {
        schemaVersion: '1.1',
        backupId,
        scope: 'platform',
        generatedAt: startedAt,
        excludeSecrets: true,
        tenantId: null,
        tenantSlug: null,
        selectedSections: activeKeys,
        platformData,
        tenantsById,
        stats: {
          recordCount: totalRecords,
          mediaManifestCount: totalMedia,
          includedTables: Array.from(includedSet),
          sectionCounts: sectionTotals,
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
      actor_platform_role: params.actorPlatformRole === undefined ? 'super_admin' : params.actorPlatformRole,
      action: params.scope === 'tenant' ? (isPartial ? 'backup.section_created' : 'backup.tenant_created') : 'backup.platform_created',
      target_type: 'tenant_backup',
      target_id: backupId,
      metadata: {
        kind: params.backupKind,
        sections: bundle.selectedSections ?? null,
        record_count: bundle.stats.recordCount,
        size_bytes: payloadBytes.byteLength,
        sha256: checksum,
      },
    });

    return { backupId, record: updated as Record<string, unknown>, bundle };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Backup failed';
    await params.admin
      .from('tenant_backups')
      .update({ status: 'failed', error_message: message })
      .eq('id', backupId);
    throw err;
  }
}

/** Converts a tenant backup bundle into a downloadable multi-file ZIP package. */
export function buildBackupZipBytes(bundle: BackupBundle): Uint8Array {
  const entries: Record<string, string | Uint8Array> = {};
  entries['manifest.json'] = JSON.stringify(
    {
      schemaVersion: bundle.schemaVersion,
      backupId: bundle.backupId,
      scope: bundle.scope,
      tenantId: bundle.tenantId,
      tenantSlug: bundle.tenantSlug,
      generatedAt: bundle.generatedAt,
      excludeSecrets: true,
      selectedSections: bundle.selectedSections ?? ALL_BACKUP_SECTION_KEYS,
      stats: bundle.stats,
    },
    null,
    2
  );
  entries['README.txt'] = [
    `BizVoxa Company Backup Archive`,
    `Backup ID: ${bundle.backupId}`,
    `Company: ${bundle.tenantSlug ?? bundle.tenantId ?? 'Platform'}`,
    `Generated: ${bundle.generatedAt}`,
    `Records: ${bundle.stats.recordCount}`,
    `Secrets Excluded: YES (API keys, webhook secrets, and tokens are never exported)`,
    ``,
    `To restore selectively inside BizVoxa, upload full-bundle.json under Settings -> Backup & Export.`,
  ].join('\n');
  entries['full-bundle.json'] = JSON.stringify(bundle, null, 2);

  if (bundle.tenantData) {
    const { tables, mediaManifest, tenant } = bundle.tenantData;
    entries['sections/company_profile.json'] = JSON.stringify(tenant, null, 2);
    for (const spec of BACKUP_SECTIONS) {
      if (spec.includeMedia) {
        if (mediaManifest.length > 0) {
          entries['media-manifest.json'] = JSON.stringify(mediaManifest, null, 2);
        }
        continue;
      }
      const sectionData: Record<string, unknown> = {};
      for (const t of spec.tenantTables) {
        if (tables[t]) sectionData[t] = tables[t];
      }
      for (const lt of spec.legacyTables) {
        const key = `legacy_${lt}`;
        if (tables[key]) sectionData[key] = tables[key];
      }
      if (Object.keys(sectionData).length > 0) {
        entries[`sections/${spec.key}.json`] = JSON.stringify(sectionData, null, 2);
      }
    }

    const contacts = tables.legacy_contacts ?? [];
    if (contacts.length > 0) {
      const headers = ['id', 'name', 'phone', 'email', 'company', 'created_at'];
      const rows = contacts.map((c) => headers.map((h) => c[h] ?? ''));
      entries['exports/contacts.csv'] = buildUtf8CsvBytes(headers, rows);
    }
  }

  return buildZipArchive(entries);
}

/** Converts a tenant backup bundle into a multi-sheet `.xlsx` workbook (one sheet per populated table). */
export function buildBackupXlsxBytes(bundle: BackupBundle): Uint8Array {
  const tables = bundle.tenantData?.tables ?? {};
  const sheets: XlsxSheet[] = [
    {
      name: 'Summary',
      headers: ['Property', 'Value'],
      rows: [
        ['Company', String(bundle.tenantData?.tenant?.name ?? bundle.tenantSlug ?? bundle.tenantId ?? '')],
        ['Backup ID', bundle.backupId],
        ['Generated At (UTC)', bundle.generatedAt],
        ['Total Records', bundle.stats.recordCount],
        ['Media Assets Listed', bundle.stats.mediaManifestCount],
        ['Secrets Excluded', 'YES'],
      ],
    },
  ];

  for (const [tableName, rows] of Object.entries(tables)) {
    if (!rows || rows.length === 0) continue;
    const headerSet = new Set<string>();
    for (const r of rows.slice(0, 50)) {
      for (const k of Object.keys(r)) headerSet.add(k);
    }
    const headers = Array.from(headerSet).slice(0, 40);
    const dataRows = rows.slice(0, 10_000).map((r) =>
      headers.map((h) => {
        const v = r[h];
        if (v === null || v === undefined) return '';
        if (typeof v === 'object') return JSON.stringify(v);
        return v;
      })
    );
    sheets.push({ name: tableName.replace(/^legacy_/, ''), headers, rows: dataRows });
  }

  if (bundle.tenantData?.mediaManifest.length) {
    sheets.push({
      name: 'media_manifest',
      headers: ['bucket', 'path', 'size', 'mimeType', 'updatedAt'],
      rows: bundle.tenantData.mediaManifest.map((m) => [m.bucket, m.path, m.size ?? '', m.mimeType ?? '', m.updatedAt ?? '']),
    });
  }

  return buildXlsxWorkbook(sheets);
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
  'availability_exceptions',
  'bookings',
  'catalogues',
  'products',
  'product_variants',
  'orders',
  'order_items',
  'invoices',
];

const RESTORABLE_LEGACY_TABLES: ReadonlyArray<{ key: string; table: string; onConflict: string; scopeCol: 'account_id' | 'none' }> = [
  { key: 'legacy_tags', table: 'tags', onConflict: 'id', scopeCol: 'account_id' },
  { key: 'legacy_custom_fields', table: 'custom_fields', onConflict: 'id', scopeCol: 'account_id' },
  { key: 'legacy_contacts', table: 'contacts', onConflict: 'id', scopeCol: 'account_id' },
  { key: 'legacy_contact_tags', table: 'contact_tags', onConflict: 'contact_id,tag_id', scopeCol: 'none' },
  { key: 'legacy_contact_custom_values', table: 'contact_custom_values', onConflict: 'contact_id,custom_field_id', scopeCol: 'none' },
  { key: 'legacy_contact_notes', table: 'contact_notes', onConflict: 'id', scopeCol: 'none' },
  { key: 'legacy_quick_replies', table: 'quick_replies', onConflict: 'id', scopeCol: 'account_id' },
  { key: 'legacy_pipelines', table: 'pipelines', onConflict: 'id', scopeCol: 'account_id' },
  { key: 'legacy_pipeline_stages', table: 'pipeline_stages', onConflict: 'id', scopeCol: 'none' },
  { key: 'legacy_deals', table: 'deals', onConflict: 'id', scopeCol: 'account_id' },
  { key: 'legacy_tasks', table: 'tasks', onConflict: 'id', scopeCol: 'account_id' },
];

const GENERATED_COLUMNS_BY_TABLE: Readonly<Record<string, readonly string[]>> = {
  contacts: ['phone_normalized'],
  ai_knowledge_chunks: ['fts'],
};

function stripGeneratedColumns(table: string, rows: Array<Record<string, unknown>>): Array<Record<string, unknown>> {
  const cols = GENERATED_COLUMNS_BY_TABLE[table];
  if (!cols || cols.length === 0) return rows;
  return rows.map((row) => {
    const clean = { ...row };
    for (const c of cols) delete clean[c];
    return clean;
  });
}

async function restoreSlice(
  admin: SupabaseClient,
  slice: TenantBackupSlice,
  expectedTenantId: string,
  options?: { selectedSections?: readonly BackupSectionKey[]; expectedLegacyAccountId?: string | null }
): Promise<{ restoredRows: number; restoredTables: string[]; warnings: string[] }> {
  if (String(slice.tenant?.id ?? '') !== expectedTenantId) {
    throw new Error('Backup tenant ID mismatch — refusing cross-tenant restore.');
  }

  const filter = resolveSectionFilters(options?.selectedSections);
  const fullRestore = !options?.selectedSections || options.selectedSections.length === 0;
  let restoredRows = 0;
  const restoredTables: string[] = [];
  const warnings: string[] = [];

  if (fullRestore || filter.activeKeys.includes('users_teams_settings')) {
    const { error } = await admin.from('tenants').upsert(slice.tenant, { onConflict: 'id' });
    if (!error) {
      restoredRows += 1;
      restoredTables.push('tenants');
    } else {
      warnings.push(`tenants: ${error.message}`);
    }
  }

  for (const tbl of RESTORABLE_TENANT_TABLES) {
    if (!fullRestore && !filter.allowedTenantTables.has(tbl)) continue;
    const rows = slice.tables[tbl];
    if (!rows || rows.length === 0) continue;
    for (const row of rows) {
      if ('tenant_id' in row && row.tenant_id !== expectedTenantId) {
        throw new Error(`Cross-tenant row detected in table "${tbl}" — restore aborted.`);
      }
    }
    const { error } = await admin.from(tbl).upsert(rows, { onConflict: 'id' });
    if (!error) {
      restoredRows += rows.length;
      restoredTables.push(tbl);
    } else {
      warnings.push(`${tbl}: ${error.message}`);
    }
  }

  // Restore legacy WACRM CRM tables (strictly pinned to expectedLegacyAccountId!)
  const expectedAcctId =
    options?.expectedLegacyAccountId ??
    (typeof slice.tenant.legacy_account_id === 'string' ? slice.tenant.legacy_account_id : null);

  if (expectedAcctId) {
    const validContactIds = new Set(
      (slice.tables.legacy_contacts ?? []).map((c) => String(c.id))
    );
    for (const spec of RESTORABLE_LEGACY_TABLES) {
      const bareTable = spec.table;
      if (!fullRestore && !filter.allowedLegacyTables.has(bareTable)) continue;
      const rows = slice.tables[spec.key];
      if (!rows || rows.length === 0) continue;
      for (const row of rows) {
        if (spec.scopeCol === 'account_id' && row.account_id !== expectedAcctId) {
          throw new Error(`Cross-account row detected in "${bareTable}" — restore aborted.`);
        }
        if (spec.scopeCol === 'none' && 'contact_id' in row && validContactIds.size > 0 && !validContactIds.has(String(row.contact_id))) {
          throw new Error(`Orphan/cross-account contact reference detected in "${bareTable}" — restore aborted.`);
        }
      }
      const { error } = await admin.from(spec.table).upsert(stripGeneratedColumns(spec.table, rows), { onConflict: spec.onConflict });
      if (!error) {
        restoredRows += rows.length;
        restoredTables.push(spec.table);
      } else {
        warnings.push(`${spec.table}: ${error.message}`);
      }
    }
  }

  return { restoredRows, restoredTables, warnings };
}

export async function restoreFromBundleObject(params: {
  admin: SupabaseClient;
  bundle: BackupBundle;
  expectedTenantId: string;
  expectedLegacyAccountId?: string | null;
  selectedSections?: readonly BackupSectionKey[];
  actorUserId: string;
  actorPlatformRole?: 'super_admin' | null;
  backupId?: string | null;
}): Promise<{ restoredRows: number; restoredTables: string[]; warnings: string[] }> {
  const { bundle } = params;
  if (bundle.scope !== 'tenant' || !bundle.tenantData || !bundle.tenantId) {
    throw new Error('Uploaded file is not a valid tenant backup bundle.');
  }
  if (bundle.tenantId !== params.expectedTenantId) {
    throw new Error('This backup belongs to a different company/tenant — cross-tenant restore is blocked.');
  }
  const res = await restoreSlice(params.admin, bundle.tenantData, params.expectedTenantId, {
    selectedSections: params.selectedSections,
    expectedLegacyAccountId: params.expectedLegacyAccountId,
  });

  await params.admin.from('audit_logs').insert({
    tenant_id: params.expectedTenantId,
    actor_user_id: params.actorUserId,
    actor_platform_role: params.actorPlatformRole ?? null,
    action: params.selectedSections?.length ? 'backup.section_restored' : 'backup.restored',
    target_type: 'tenant_backup',
    target_id: params.backupId ?? bundle.backupId ?? null,
    metadata: {
      scope: 'tenant',
      sections: params.selectedSections ?? null,
      restored_rows: res.restoredRows,
      restored_tables: res.restoredTables,
      warnings_count: res.warnings.length,
      source: params.backupId ? 'stored_backup' : 'uploaded_file',
    },
  });

  return res;
}

export async function restoreFromStoredBackup(params: {
  admin: SupabaseClient;
  backupId: string;
  actorUserId: string;
  expectedTenantId?: string;
  expectedLegacyAccountId?: string | null;
  selectedSections?: readonly BackupSectionKey[];
  actorPlatformRole?: 'super_admin' | null;
}): Promise<{ restoredRows: number; restoredTables?: string[]; warnings?: string[]; scope: 'tenant' | 'platform' }> {
  const { data: meta, error: metaErr } = await params.admin
    .from('tenant_backups')
    .select('*')
    .eq('id', params.backupId)
    .maybeSingle();

  if (metaErr || !meta) throw new Error('Backup record not found');
  if (params.expectedTenantId && (meta.scope !== 'tenant' || meta.tenant_id !== params.expectedTenantId)) {
    throw new Error('Forbidden: backup does not belong to your company.');
  }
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
  let restoredTables: string[] = [];
  let warnings: string[] = [];

  if (bundle.scope === 'tenant') {
    if (!bundle.tenantData || !bundle.tenantId) {
      throw new Error('Malformed tenant backup bundle');
    }
    const r = await restoreSlice(params.admin, bundle.tenantData, bundle.tenantId, {
      selectedSections: params.selectedSections,
      expectedLegacyAccountId: params.expectedLegacyAccountId,
    });
    restoredRows = r.restoredRows;
    restoredTables = r.restoredTables;
    warnings = r.warnings;
  } else {
    if (bundle.platformData) {
      for (const tbl of ['plans', 'feature_flags', 'platform_settings', 'tracking_tags']) {
        const rows = bundle.platformData[tbl];
        if (!rows || rows.length === 0) continue;
        const onConflict = tbl === 'feature_flags' || tbl === 'platform_settings' ? 'key' : 'id';
        const { error } = await params.admin.from(tbl).upsert(rows, { onConflict });
        if (!error) restoredRows += rows.length;
      }
    }
    if (bundle.tenantsById) {
      for (const [tId, slice] of Object.entries(bundle.tenantsById)) {
        const r = await restoreSlice(params.admin, slice, tId);
        restoredRows += r.restoredRows;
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
    actor_platform_role: params.actorPlatformRole === undefined ? 'super_admin' : params.actorPlatformRole,
    action: params.selectedSections?.length ? 'backup.section_restored' : 'backup.restored',
    target_type: 'tenant_backup',
    target_id: params.backupId,
    metadata: {
      scope: meta.scope,
      sections: params.selectedSections ?? null,
      restored_rows: restoredRows,
      restored_tables: restoredTables,
      warnings_count: warnings.length,
      sha256_verified: true,
    },
  });

  return { restoredRows, restoredTables, warnings, scope: bundle.scope };
}
