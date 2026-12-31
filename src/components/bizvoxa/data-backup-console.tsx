'use client';

import { useCallback, useEffect, useState } from 'react';
import {
  ArchiveRestore,
  CheckCircle2,
  DatabaseBackup,
  Download,
  FileSpreadsheet,
  FileText,
  FolderArchive,
  HardDriveDownload,
  Loader2,
  RefreshCw,
  ShieldCheck,
  Trash2,
  Upload,
} from 'lucide-react';
import {
  AdminFeedbackBanner,
  AdminModal,
  readApiJson,
  useAdminAction,
} from '@/components/bizvoxa/super-admin/admin-ui';
import { StatusPill, formatBytes, formatDateTime } from '@/components/bizvoxa/super-admin/types';

interface SectionMeta {
  key: string;
  label: string;
  description: string;
}

interface BackupRow {
  id: string;
  scope: string;
  tenant_id: string;
  tenant_slug_snapshot: string | null;
  backup_kind: string;
  status: string;
  format: string;
  record_count: number;
  media_manifest_count: number;
  size_bytes: number;
  sha256_checksum: string | null;
  included_tables: string[] | null;
  error_message: string | null;
  created_at: string;
  completed_at: string | null;
  restored_at: string | null;
}

interface UploadedBundlePreview {
  fileName: string;
  tenantId: string;
  tenantSlug: string | null;
  generatedAt: string;
  recordCount: number;
  selectedSections: string[];
  raw: Record<string, unknown>;
}

/**
 * Self-service Tenant Data Export, Full/Section-Wise Backup & Restore Console.
 * Mounted inside `/settings?tab=backup`. Reuses `AdminFeedbackBanner`, `AdminModal`,
 * and `useAdminAction()` with zero duplication.
 */
export function DataBackupConsole() {
  const [tenantId, setTenantId] = useState<string>('');
  const [sections, setSections] = useState<SectionMeta[]>([]);
  const [selectedKeys, setSelectedKeys] = useState<string[]>([]);
  const [backups, setBackups] = useState<BackupRow[]>([]);
  const [loading, setLoading] = useState(true);

  // Restore modal state
  const [restoreBackup, setRestoreBackup] = useState<BackupRow | null>(null);
  const [restoreUpload, setRestoreUpload] = useState<UploadedBundlePreview | null>(null);
  const [restoreSections, setRestoreSections] = useState<string[]>([]);
  const [confirmPhrase, setConfirmPhrase] = useState('');

  // Delete modal state
  const [deleteTarget, setDeleteTarget] = useState<BackupRow | null>(null);

  const { busyKey, isBusy, feedback, setFeedback, clearFeedback, runAction } = useAdminAction();

  const fetchBackups = useCallback(async () => {
    const res = await fetch('/api/tenant/backups', { cache: 'no-store' });
    const body = await readApiJson<{
      tenantId?: string;
      sections?: SectionMeta[];
      data?: BackupRow[];
      error?: string;
    }>(res, 'Could not load backups');
    setTenantId(body.tenantId ?? '');
    const secs = body.sections ?? [];
    setSections(secs);
    setSelectedKeys((prev) => (prev.length > 0 ? prev : secs.map((s) => s.key)));
    setBackups(body.data ?? []);
    return (body.data ?? []).length;
  }, []);

  useEffect(() => {
    let cancelled = false;
    async function init() {
      try {
        const res = await fetch('/api/tenant/backups', { cache: 'no-store' });
        if (cancelled) return;
        const body = await readApiJson<{
          tenantId?: string;
          sections?: SectionMeta[];
          data?: BackupRow[];
          error?: string;
        }>(res, 'Could not load backups');
        if (!cancelled) {
          setTenantId(body.tenantId ?? '');
          const secs = body.sections ?? [];
          setSections(secs);
          setSelectedKeys(secs.map((s) => s.key));
          setBackups(body.data ?? []);
        }
      } catch (err) {
        if (!cancelled) {
          setFeedback({ tone: 'err', text: err instanceof Error ? err.message : 'Could not load backup settings.' });
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    void init();
    return () => { cancelled = true; };
  }, [setFeedback]);

  function toggleKey(key: string) {
    setSelectedKeys((prev) => (prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]));
  }

  function toggleRestoreKey(key: string) {
    setRestoreSections((prev) => (prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]));
  }

  async function handleCreateBackup(mode: 'full' | 'sections') {
    if (mode === 'sections' && selectedKeys.length === 0) {
      setFeedback({ tone: 'err', text: 'Select at least one section before creating a section-wise backup.' });
      return;
    }
    await runAction(
      `backup:create:${mode}`,
      mode === 'full' ? 'Creating complete company backup (SHA-256 sealed)...' : `Creating backup for ${selectedKeys.length} selected section(s)...`,
      async () => {
        const res = await fetch('/api/tenant/backups', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(mode === 'full' ? {} : { selectedSections: selectedKeys }),
        });
        const body = await readApiJson<{ data?: BackupRow; error?: string }>(res, 'Backup creation failed');
        await fetchBackups();
        return body.data;
      },
      (rec) => `Backup created (${rec?.record_count ?? 0} records, ${formatBytes(rec?.size_bytes)}). SHA-256 verified.`
    );
  }

  async function handleDownloadExport(format: 'zip' | 'xlsx' | 'json') {
    if (selectedKeys.length === 0) {
      setFeedback({ tone: 'err', text: 'Select at least one section to export.' });
      return;
    }
    await runAction(
      `export:${format}`,
      `Preparing ${format.toUpperCase()} company export...`,
      async () => {
        const qs = new URLSearchParams({ format, sections: selectedKeys.join(',') });
        const res = await fetch(`/api/tenant/exports?${qs.toString()}`);
        if (!res.ok) {
          const j = (await res.json().catch(() => ({}))) as { error?: string };
          throw new Error(j.error ?? `Export failed (HTTP ${res.status})`);
        }
        const blob = await res.blob();
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        const disp = res.headers.get('content-disposition') ?? '';
        const match = disp.match(/filename="([^"]+)"/);
        a.download = match?.[1] ?? `BizVoxa-Export.${format}`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
        return true;
      },
      `Company data exported as ${format.toUpperCase()} cleanly (zero secrets included).`
    );
  }

  async function handleDownloadStoredBackup(b: BackupRow, format: 'zip' | 'json') {
    await runAction(
      `backup:dl:${b.id}:${format}`,
      `Downloading ${format.toUpperCase()} backup archive...`,
      async () => {
        const res = await fetch(`/api/tenant/backups/${encodeURIComponent(b.id)}/download?format=${format}`);
        if (!res.ok) {
          const j = (await res.json().catch(() => ({}))) as { error?: string };
          throw new Error(j.error ?? `Download failed (HTTP ${res.status})`);
        }
        const blob = await res.blob();
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        const disp = res.headers.get('content-disposition') ?? '';
        const match = disp.match(/filename="([^"]+)"/);
        a.download = match?.[1] ?? `BizVoxa-Backup-${b.id.slice(0, 8)}.${format}`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
        return true;
      },
      `Backup downloaded as ${format.toUpperCase()}.`
    );
  }

  async function handleUploadFileSelect(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as Record<string, unknown>;
      if (parsed.scope !== 'tenant' || !parsed.tenantData || typeof parsed.tenantId !== 'string') {
        setFeedback({ tone: 'err', text: 'Invalid file: upload a BizVoxa tenant backup JSON file (e.g. full-bundle.json from a backup ZIP).' });
        return;
      }
      if (tenantId && parsed.tenantId !== tenantId) {
        setFeedback({ tone: 'err', text: 'Tenant mismatch: this backup file belongs to a different company and cannot be restored here.' });
        return;
      }
      const stats = (parsed.stats ?? {}) as { recordCount?: number };
      const secs = Array.isArray(parsed.selectedSections)
        ? (parsed.selectedSections.filter((s) => typeof s === 'string') as string[])
        : sections.map((s) => s.key);
      setRestoreBackup(null);
      setRestoreUpload({
        fileName: file.name,
        tenantId: parsed.tenantId,
        tenantSlug: typeof parsed.tenantSlug === 'string' ? parsed.tenantSlug : null,
        generatedAt: typeof parsed.generatedAt === 'string' ? parsed.generatedAt : '',
        recordCount: Number(stats.recordCount ?? 0),
        selectedSections: secs,
        raw: parsed,
      });
      setRestoreSections(secs);
      setConfirmPhrase('');
      setFeedback({ tone: 'ok', text: `Validated "${file.name}" (${Number(stats.recordCount ?? 0)} records). Confirm restore in the popup.` });
    } catch {
      setFeedback({ tone: 'err', text: 'Could not parse backup file. Ensure it is a valid JSON backup bundle.' });
    }
  }

  async function executeRestore() {
    if (confirmPhrase !== 'RESTORE') return;
    if (restoreSections.length === 0) {
      setFeedback({ tone: 'err', text: 'Select at least one section to restore.' });
      return;
    }
    const payload = restoreBackup
      ? { confirmPhrase: 'RESTORE', backupId: restoreBackup.id, selectedSections: restoreSections }
      : restoreUpload
        ? { confirmPhrase: 'RESTORE', uploadedBundle: restoreUpload.raw, selectedSections: restoreSections }
        : null;
    if (!payload) return;

    const out = await runAction(
      'backup:restore',
      'Validating integrity and restoring selected sections...',
      async () => {
        const res = await fetch('/api/tenant/backups/restore', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(payload),
        });
        const body = await readApiJson<{ restoredRows?: number; restoredTables?: string[]; warnings?: string[]; error?: string }>(res, 'Restore failed');
        await fetchBackups();
        return body;
      },
      (r) =>
        `Restore complete: ${r.restoredRows ?? 0} record(s) upserted across ${(r.restoredTables ?? []).length} table(s).${
          (r.warnings?.length ?? 0) > 0 ? ` (${r.warnings?.length} partial warning(s) logged)` : ''
        }`
    );
    if (out) {
      setRestoreBackup(null);
      setRestoreUpload(null);
      setConfirmPhrase('');
    }
  }

  async function executeDelete() {
    if (!deleteTarget) return;
    const id = deleteTarget.id;
    const ok = await runAction(
      `backup:delete:${id}`,
      'Deleting backup archive...',
      async () => {
        const res = await fetch(`/api/tenant/backups/${encodeURIComponent(id)}`, { method: 'DELETE' });
        await readApiJson(res, 'Could not delete backup');
        await fetchBackups();
        return true;
      },
      'Backup archive deleted cleanly.'
    );
    if (ok) setDeleteTarget(null);
  }

  const allSelected = sections.length > 0 && selectedKeys.length === sections.length;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 text-lg font-bold text-foreground">
            <DatabaseBackup className="h-5 w-5 text-[#006B5C]" aria-hidden="true" />
            Data Export, Backup &amp; Restore
          </h2>
          <p className="mt-0.5 text-sm text-muted-foreground">
            Export contacts or complete company data, create full or section-wise backups, and restore safely — isolated to your company only.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void runAction('refresh', 'Refreshing backup history...', fetchBackups, (n) => `Loaded ${n} backup(s).`)}
          disabled={busyKey === 'refresh'}
          className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-border bg-card px-3 py-1.5 text-xs font-semibold hover:bg-muted disabled:opacity-60"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${busyKey === 'refresh' ? 'animate-spin' : ''}`} aria-hidden="true" />
          Refresh
        </button>
      </div>

      <div className="flex items-start gap-2 rounded-xl border border-[#006B5C]/25 bg-[#E6F4EE]/70 p-3.5 text-xs text-[#00382E] dark:bg-[#009F88]/10 dark:text-[#A7F3D0]">
        <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-[#006B5C]" aria-hidden="true" />
        <p>
          <strong>Strict Tenant Isolation &amp; Zero Secret Leaks:</strong> Backups &amp; exports contain ONLY your company&apos;s data. API keys, webhook secrets, and WhatsApp tokens are automatically excluded. Every stored backup is sealed with a SHA-256 checksum verified before download or restore.
        </p>
      </div>

      <AdminFeedbackBanner feedback={feedback} onDismiss={clearFeedback} />

      {/* Quick Contacts Exports + Module Selector */}
      <section className="space-y-4 rounded-xl border border-border bg-card p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-bold text-foreground">Select Modules for Export or Section-Wise Backup</h3>
            <p className="text-xs text-muted-foreground">
              Choose specific sections below or keep all {sections.length} selected for a complete company package.
            </p>
          </div>
          <div className="flex items-center gap-2 text-xs">
            <button
              type="button"
              onClick={() => setSelectedKeys(sections.map((s) => s.key))}
              className="font-semibold text-[#006B5C] hover:underline"
            >
              Select all
            </button>
            <span className="text-muted-foreground">·</span>
            <button
              type="button"
              onClick={() => setSelectedKeys([])}
              className="font-semibold text-muted-foreground hover:underline"
            >
              Clear
            </button>
          </div>
        </div>

        {loading ? (
          <div className="flex items-center gap-2 py-4 text-xs text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin text-[#006B5C]" aria-hidden="true" />
            Loading company modules...
          </div>
        ) : (
          <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
            {sections.map((s) => {
              const checked = selectedKeys.includes(s.key);
              return (
                <label
                  key={s.key}
                  className={`flex cursor-pointer items-start gap-2.5 rounded-lg border p-3 text-xs transition-colors ${
                    checked
                      ? 'border-[#006B5C]/50 bg-[#E6F4EE]/45 dark:bg-[#009F88]/10'
                      : 'border-border bg-background hover:bg-muted/30'
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => toggleKey(s.key)}
                    className="mt-0.5 h-4 w-4 accent-[#006B5C]"
                  />
                  <span className="min-w-0">
                    <span className="block font-semibold text-foreground">{s.label}</span>
                    <span className="mt-0.5 block text-[11px] leading-snug text-muted-foreground">{s.description}</span>
                  </span>
                </label>
              );
            })}
          </div>
        )}

        <div className="flex flex-wrap items-center gap-2 border-t border-border pt-4">
          <button
            type="button"
            disabled={isBusy}
            onClick={() => void handleCreateBackup('full')}
            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg bg-[#006B5C] px-4 py-2 text-xs font-semibold text-white hover:bg-[#00584B] disabled:opacity-60"
          >
            {busyKey === 'backup:create:full' ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <DatabaseBackup className="h-3.5 w-3.5" aria-hidden="true" />}
            Create Full Backup
          </button>
          <button
            type="button"
            disabled={isBusy || selectedKeys.length === 0 || allSelected}
            onClick={() => void handleCreateBackup('sections')}
            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-[#006B5C]/40 bg-[#E6F4EE]/70 px-3.5 py-2 text-xs font-semibold text-[#00473D] hover:bg-[#D4EBE2] disabled:opacity-50"
          >
            {busyKey === 'backup:create:sections' ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <FolderArchive className="h-3.5 w-3.5" aria-hidden="true" />}
            Backup Selected ({selectedKeys.length})
          </button>

          <div className="h-6 w-px bg-border max-sm:hidden" aria-hidden="true" />

          <button
            type="button"
            disabled={isBusy || selectedKeys.length === 0}
            onClick={() => void handleDownloadExport('zip')}
            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-border bg-background px-3 py-2 text-xs font-semibold hover:bg-muted disabled:opacity-50"
          >
            <HardDriveDownload className="h-3.5 w-3.5 text-[#006B5C]" aria-hidden="true" />
            Export ZIP
          </button>
          <button
            type="button"
            disabled={isBusy || selectedKeys.length === 0}
            onClick={() => void handleDownloadExport('xlsx')}
            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-border bg-background px-3 py-2 text-xs font-semibold hover:bg-muted disabled:opacity-50"
          >
            <FileSpreadsheet className="h-3.5 w-3.5 text-[#006B5C]" aria-hidden="true" />
            Export Excel (.xlsx)
          </button>
          <button
            type="button"
            disabled={isBusy || selectedKeys.length === 0}
            onClick={() => void handleDownloadExport('json')}
            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-border bg-background px-3 py-2 text-xs font-semibold hover:bg-muted disabled:opacity-50"
          >
            <FileText className="h-3.5 w-3.5 text-[#006B5C]" aria-hidden="true" />
            Export JSON
          </button>
        </div>

        {/* Direct Contacts Shortcuts */}
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-muted/20 px-3.5 py-2.5 text-xs">
          <span className="font-semibold text-foreground">Quick Contacts Export:</span>
          <a href="/api/contacts/export?format=xlsx" className="inline-flex items-center gap-1 rounded border border-border bg-card px-2.5 py-1 font-medium text-[#006B5C] hover:bg-muted">
            <FileSpreadsheet className="h-3 w-3" aria-hidden="true" /> Excel (.xlsx)
          </a>
          <a href="/api/contacts/export?format=csv" className="inline-flex items-center gap-1 rounded border border-border bg-card px-2.5 py-1 font-medium text-[#006B5C] hover:bg-muted">
            <Download className="h-3 w-3" aria-hidden="true" /> CSV (.csv)
          </a>
          <a href="/api/contacts/export?format=pdf" className="inline-flex items-center gap-1 rounded border border-border bg-card px-2.5 py-1 font-medium text-[#006B5C] hover:bg-muted">
            <FileText className="h-3 w-3" aria-hidden="true" /> PDF (.pdf)
          </a>
        </div>
      </section>

      {/* Restore from Uploaded Backup File */}
      <section className="flex flex-col gap-3 rounded-xl border border-border bg-card p-5 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h3 className="flex items-center gap-1.5 text-sm font-bold text-foreground">
            <ArchiveRestore className="h-4 w-4 text-[#006B5C]" aria-hidden="true" />
            Restore from Uploaded Backup File
          </h3>
          <p className="mt-0.5 text-xs text-muted-foreground">
            Upload a previously downloaded BizVoxa <code className="font-mono">.json</code> bundle (or <code className="font-mono">full-bundle.json</code> from a backup ZIP). Validated against your company ID before restoring.
          </p>
        </div>
        <label className="inline-flex min-h-[40px] cursor-pointer items-center justify-center gap-1.5 rounded-lg border border-[#006B5C]/40 bg-[#E6F4EE]/70 px-4 py-2 text-xs font-semibold text-[#00473D] hover:bg-[#D4EBE2] whitespace-nowrap">
          <Upload className="h-3.5 w-3.5" aria-hidden="true" />
          Upload Backup (.json)
          <input type="file" accept=".json,application/json" className="sr-only" onChange={(e) => void handleUploadFileSelect(e)} />
        </label>
      </section>

      {/* Backup History */}
      <section className="rounded-xl border border-border bg-card">
        <div className="border-b border-border px-5 py-3.5">
          <h3 className="text-sm font-bold text-foreground">Backup History ({backups.length})</h3>
        </div>

        <div className="hidden overflow-x-auto md:block" tabIndex={0} aria-label="Company backup history table">
          <table className="w-full min-w-[760px] text-left text-xs">
            <thead className="bg-muted/40 uppercase text-muted-foreground">
              <tr>
                <th className="px-4 py-2.5">Created / Checksum</th>
                <th className="px-4 py-2.5">Type</th>
                <th className="px-4 py-2.5">Records / Size</th>
                <th className="px-4 py-2.5">Status</th>
                <th className="px-4 py-2.5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border/70">
              {backups.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-4 py-8 text-center text-muted-foreground">
                    No backups created yet. Click <strong>Create Full Backup</strong> above to seal your first snapshot.
                  </td>
                </tr>
              ) : (
                backups.map((b) => (
                  <tr key={b.id}>
                    <td className="px-4 py-3">
                      <p className="font-medium text-foreground">{formatDateTime(b.created_at)}</p>
                      <p className="font-mono text-[10px] text-muted-foreground">
                        {b.sha256_checksum ? `SHA256: ${b.sha256_checksum.slice(0, 14)}…` : b.id.slice(0, 8)}
                      </p>
                    </td>
                    <td className="px-4 py-3">
                      <span className="rounded bg-muted px-2 py-0.5 font-mono text-[11px] font-semibold">
                        {b.format === 'json_section_bundle' ? 'Section-wise' : 'Full Backup'}
                      </span>
                    </td>
                    <td className="px-4 py-3 font-mono text-[11px]">
                      {b.record_count} rows · {formatBytes(b.size_bytes)}
                    </td>
                    <td className="px-4 py-3">
                      <StatusPill status={b.status} />
                      {b.error_message && <p className="mt-1 text-[10px] text-[#BA1A1A]">{b.error_message}</p>}
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex flex-wrap justify-end gap-1.5">
                        {['completed', 'restored'].includes(b.status) && (
                          <>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleDownloadStoredBackup(b, 'zip')}
                              className="inline-flex items-center gap-1 rounded border border-border px-2 py-1 font-medium hover:bg-muted disabled:opacity-50"
                            >
                              <Download className="h-3 w-3" aria-hidden="true" />
                              ZIP
                            </button>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleDownloadStoredBackup(b, 'json')}
                              className="inline-flex items-center gap-1 rounded border border-border px-2 py-1 font-medium hover:bg-muted disabled:opacity-50"
                            >
                              JSON
                            </button>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => {
                                setRestoreUpload(null);
                                setRestoreBackup(b);
                                setRestoreSections(sections.map((s) => s.key));
                                setConfirmPhrase('');
                              }}
                              className="inline-flex items-center gap-1 rounded border border-[#006B5C]/40 bg-[#E6F4EE]/60 px-2 py-1 font-semibold text-[#00473D] hover:bg-[#D4EBE2]"
                            >
                              <ArchiveRestore className="h-3 w-3" aria-hidden="true" />
                              Restore
                            </button>
                          </>
                        )}
                        <button
                          type="button"
                          disabled={isBusy}
                          aria-label={`Delete backup ${b.id}`}
                          onClick={() => setDeleteTarget(b)}
                          className="inline-flex items-center gap-1 rounded border border-[#BA1A1A]/30 px-2 py-1 text-[#BA1A1A] hover:bg-[#FFEDE9]/60"
                        >
                          <Trash2 className="h-3 w-3" aria-hidden="true" />
                          Delete
                        </button>
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        {/* Mobile Cards (< md) */}
        <div className="divide-y divide-border/70 md:hidden">
          {backups.length === 0 ? (
            <p className="px-4 py-6 text-center text-xs text-muted-foreground">No backups created yet.</p>
          ) : (
            backups.map((b) => (
              <article key={b.id} className="space-y-2.5 p-4 text-xs">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <p className="font-semibold text-foreground">{formatDateTime(b.created_at)}</p>
                    <p className="font-mono text-[11px] text-muted-foreground">
                      {b.format === 'json_section_bundle' ? 'Section-wise' : 'Full Backup'} · {b.record_count} rows · {formatBytes(b.size_bytes)}
                    </p>
                  </div>
                  <StatusPill status={b.status} />
                </div>
                <div className="grid grid-cols-2 gap-2">
                  {['completed', 'restored'].includes(b.status) && (
                    <>
                      <button
                        type="button"
                        onClick={() => void handleDownloadStoredBackup(b, 'zip')}
                        className="min-h-[38px] rounded-lg border border-border bg-background px-3 font-semibold"
                      >
                        Download ZIP
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setRestoreUpload(null);
                          setRestoreBackup(b);
                          setRestoreSections(sections.map((s) => s.key));
                          setConfirmPhrase('');
                        }}
                        className="min-h-[38px] rounded-lg border border-[#006B5C]/40 bg-[#E6F4EE]/70 px-3 font-semibold text-[#00473D]"
                      >
                        Restore
                      </button>
                    </>
                  )}
                  <button
                    type="button"
                    onClick={() => setDeleteTarget(b)}
                    className="col-span-2 min-h-[38px] rounded-lg border border-[#BA1A1A]/30 px-3 font-semibold text-[#BA1A1A]"
                  >
                    Delete Backup
                  </button>
                </div>
              </article>
            ))
          )}
        </div>
      </section>

      {/* Restore Confirmation Modal */}
      <AdminModal
        open={Boolean(restoreBackup || restoreUpload)}
        onClose={() => { setRestoreBackup(null); setRestoreUpload(null); setConfirmPhrase(''); }}
        title={restoreUpload ? `Restore from "${restoreUpload.fileName}"` : 'Restore Company Backup'}
        subtitle={
          restoreUpload
            ? `${restoreUpload.recordCount} records · Generated ${formatDateTime(restoreUpload.generatedAt)}`
            : restoreBackup
              ? `${restoreBackup.record_count} records · Created ${formatDateTime(restoreBackup.created_at)}`
              : undefined
        }
        icon={<ArchiveRestore className="h-5 w-5 text-[#006B5C]" aria-hidden="true" />}
        role="alertdialog"
        tone="warn"
        size="lg"
        busy={busyKey === 'backup:restore'}
        footer={
          <>
            <button
              type="button"
              disabled={busyKey === 'backup:restore'}
              onClick={() => { setRestoreBackup(null); setRestoreUpload(null); setConfirmPhrase(''); }}
              className="min-h-[40px] rounded-lg border border-border bg-background px-4 py-2 text-xs font-semibold hover:bg-muted"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={busyKey === 'backup:restore' || confirmPhrase !== 'RESTORE' || restoreSections.length === 0}
              onClick={() => void executeRestore()}
              className="inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-lg bg-[#006B5C] px-4 py-2 text-xs font-semibold text-white hover:bg-[#00584B] disabled:opacity-50"
            >
              {busyKey === 'backup:restore' ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />}
              {busyKey === 'backup:restore' ? 'Restoring...' : `Confirm Restore (${restoreSections.length})`}
            </button>
          </>
        }
      >
        <div className="space-y-4 text-xs">
          <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-amber-950 dark:text-amber-200">
            Restoring upserts records cleanly by primary ID to prevent duplicate rows while verifying SHA-256 checksum &amp; strict company ID isolation. Select which sections you want to restore:
          </div>
          <div className="grid gap-2 sm:grid-cols-2">
            {sections.map((s) => (
              <label key={s.key} className="flex items-start gap-2 rounded-lg border border-border bg-background p-2.5">
                <input
                  type="checkbox"
                  checked={restoreSections.includes(s.key)}
                  onChange={() => toggleRestoreKey(s.key)}
                  className="mt-0.5 h-4 w-4 accent-[#006B5C]"
                />
                <span className="font-semibold text-foreground">{s.label}</span>
              </label>
            ))}
          </div>
          <label className="block font-semibold text-foreground">
            Type <span className="font-mono text-[#006B5C]">RESTORE</span> to confirm
            <input
              data-autofocus="true"
              value={confirmPhrase}
              onChange={(e) => setConfirmPhrase(e.target.value)}
              placeholder="RESTORE"
              autoComplete="off"
              className="mt-1.5 min-h-[40px] w-full rounded-lg border border-border bg-background px-3 py-2 font-mono text-sm"
            />
          </label>
        </div>
      </AdminModal>

      {/* Delete Confirmation Modal */}
      <AdminModal
        open={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        title="Delete Backup Archive"
        subtitle={deleteTarget ? `${formatDateTime(deleteTarget.created_at)} · ${formatBytes(deleteTarget.size_bytes)}` : undefined}
        icon={<Trash2 className="h-5 w-5 text-[#BA1A1A]" aria-hidden="true" />}
        role="alertdialog"
        tone="danger"
        size="sm"
        busy={Boolean(deleteTarget && busyKey === `backup:delete:${deleteTarget.id}`)}
        footer={
          <>
            <button
              type="button"
              disabled={isBusy}
              onClick={() => setDeleteTarget(null)}
              className="min-h-[40px] rounded-lg border border-border bg-background px-4 py-2 text-xs font-semibold hover:bg-muted"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={isBusy}
              onClick={() => void executeDelete()}
              className="inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-lg bg-[#BA1A1A] px-4 py-2 text-xs font-semibold text-white hover:bg-[#9B1515] disabled:opacity-60"
            >
              {deleteTarget && busyKey === `backup:delete:${deleteTarget.id}` && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
              Confirm Delete
            </button>
          </>
        }
      >
        <p className="text-xs text-foreground">
          This permanently deletes the stored backup file from private storage. Live company records are NOT affected.
        </p>
      </AdminModal>
    </div>
  );
}
