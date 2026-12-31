'use client';

import { useCallback, useEffect, useState } from 'react';
import {
  Clock,
  DatabaseBackup,
  Download,
  Play,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import { StatusPill, formatBytes, formatDateTime, type TenantRow } from './types';

interface BackupRow {
  id: string;
  scope: 'tenant' | 'platform';
  tenant_id: string | null;
  tenantName: string;
  tenant_slug_snapshot: string | null;
  backup_kind: 'manual' | 'scheduled';
  status: string;
  record_count: number;
  media_manifest_count: number;
  size_bytes: number;
  sha256_checksum: string | null;
  created_at: string;
  restored_at: string | null;
}

interface ScheduleRow {
  id: string;
  name: string;
  scope: 'tenant' | 'platform';
  tenantName: string;
  cadence: 'daily' | 'weekly' | 'monthly';
  hour_utc: number;
  retention_count: number;
  enabled: boolean;
  last_run_at: string | null;
  next_run_at: string;
}

export function BackupsPanel() {
  const [backups, setBackups] = useState<BackupRow[]>([]);
  const [schedules, setSchedules] = useState<ScheduleRow[]>([]);
  const [tenants, setTenants] = useState<TenantRow[]>([]);
  const [selectedTenantId, setSelectedTenantId] = useState('');
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);

  const [restoreTarget, setRestoreTarget] = useState<BackupRow | null>(null);
  const [confirmPhrase, setConfirmPhrase] = useState('');

  const [schedName, setSchedName] = useState('');
  const [schedScope, setSchedScope] = useState<'tenant' | 'platform'>('platform');
  const [schedTenantId, setSchedTenantId] = useState('');
  const [schedCadence, setSchedCadence] = useState<'daily' | 'weekly' | 'monthly'>('daily');
  const [schedHour, setSchedHour] = useState(2);
  const [schedRetention, setSchedRetention] = useState(14);

  const load = useCallback(async () => {
    const [bRes, sRes, tRes] = await Promise.all([
      fetch('/api/admin/backups', { cache: 'no-store' }),
      fetch('/api/admin/backup-schedules', { cache: 'no-store' }),
      fetch('/api/admin/tenants', { cache: 'no-store' }),
    ]);
    if (bRes.ok) setBackups(((await bRes.json()) as { data?: BackupRow[] }).data ?? []);
    if (sRes.ok) setSchedules(((await sRes.json()) as { data?: ScheduleRow[] }).data ?? []);
    if (tRes.ok) {
      const list = ((await tRes.json()) as { data?: TenantRow[] }).data ?? [];
      setTenants(list);
      setSelectedTenantId((prev) => prev || list[0]?.id || '');
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    async function init() {
      const [bRes, sRes, tRes] = await Promise.all([
        fetch('/api/admin/backups', { cache: 'no-store' }),
        fetch('/api/admin/backup-schedules', { cache: 'no-store' }),
        fetch('/api/admin/tenants', { cache: 'no-store' }),
      ]);
      if (cancelled) return;
      if (bRes.ok) setBackups(((await bRes.json()) as { data?: BackupRow[] }).data ?? []);
      if (sRes.ok) setSchedules(((await sRes.json()) as { data?: ScheduleRow[] }).data ?? []);
      if (tRes.ok) {
        const list = ((await tRes.json()) as { data?: TenantRow[] }).data ?? [];
        setTenants(list);
        if (list[0]?.id) setSelectedTenantId(list[0].id);
      }
    }
    void init();
    return () => { cancelled = true; };
  }, []);

  async function generateBackup(scope: 'tenant' | 'platform') {
    if (scope === 'tenant' && !selectedTenantId) {
      setFeedback('Please choose a company first.');
      return;
    }
    setBusy(true);
    setFeedback(scope === 'platform' ? 'Generating isolated platform-wide backup...' : 'Generating company backup...');
    try {
      const res = await fetch('/api/admin/backups', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(scope === 'platform' ? { scope: 'platform' } : { scope: 'tenant', tenantId: selectedTenantId }),
      });
      const body = (await res.json().catch(() => ({}))) as { error?: string; data?: { record_count?: number; size_bytes?: number } };
      if (!res.ok) {
        setFeedback(body.error ?? 'Backup generation failed.');
      } else {
        setFeedback(`Backup saved (${body.data?.record_count ?? 0} records · ${formatBytes(body.data?.size_bytes)}). SHA-256 verified.`);
        await load();
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleRestore() {
    if (!restoreTarget) return;
    setBusy(true);
    setFeedback('Verifying SHA-256 checksum and restoring backup...');
    try {
      const res = await fetch(`/api/admin/backups/${restoreTarget.id}/restore`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ confirmPhrase }),
      });
      const body = (await res.json().catch(() => ({}))) as { error?: string; data?: { restoredRows?: number } };
      if (!res.ok) {
        setFeedback(body.error ?? 'Restore aborted.');
      } else {
        setFeedback(`Restore complete (${body.data?.restoredRows ?? 0} rows restored with verified SHA-256 checksum).`);
        setRestoreTarget(null);
        setConfirmPhrase('');
        await load();
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleDelete(id: string) {
    const res = await fetch(`/api/admin/backups/${id}`, { method: 'DELETE' });
    if (res.ok) { setFeedback('Backup archive removed.'); await load(); }
  }

  async function createSchedule(e: React.FormEvent) {
    e.preventDefault();
    const res = await fetch('/api/admin/backup-schedules', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: schedName,
        scope: schedScope,
        tenantId: schedScope === 'tenant' ? schedTenantId : null,
        cadence: schedCadence,
        hourUtc: Number(schedHour),
        retentionCount: Number(schedRetention),
        enabled: true,
      }),
    });
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    if (!res.ok) { setFeedback(body.error ?? 'Could not create schedule.'); return; }
    setSchedName('');
    setFeedback('Automatic backup schedule created.');
    await load();
  }

  async function runDueSchedules() {
    setBusy(true);
    try {
      const res = await fetch('/api/admin/backups/run-scheduled', { method: 'POST' });
      const body = (await res.json().catch(() => ({}))) as { executedCount?: number; error?: string };
      setFeedback(res.ok ? `Executed ${body.executedCount ?? 0} due backup schedule(s).` : (body.error ?? 'Schedule runner failed.'));
      await load();
    } finally {
      setBusy(false);
    }
  }

  const expectedRestorePhrase = restoreTarget
    ? restoreTarget.scope === 'platform'
      ? 'RESTORE PLATFORM'
      : `RESTORE ${restoreTarget.tenant_slug_snapshot ?? ''}`
    : '';

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 text-lg font-bold">
            <DatabaseBackup className="h-5 w-5 text-[#006B5C]" />
            Company-Wise &amp; Platform-Wide Backup / Recovery
          </h2>
          <p className="text-sm text-muted-foreground">
            Private bucket (<code className="font-mono text-xs">platform-backups</code>), SHA-256 verified, logically isolated per company, zero secret key leakage.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <span className="inline-flex items-center gap-1 rounded-full bg-[#E6F4EE] px-2.5 py-1 text-xs font-semibold text-[#00473D]">
            <ShieldCheck className="h-3.5 w-3.5" />
            Secrets Excluded
          </span>
          <button type="button" onClick={() => void load()} className="inline-flex items-center gap-1 rounded-lg border border-border bg-card px-3 py-1.5 text-xs"><RefreshCw className="h-3.5 w-3.5" />Refresh</button>
        </div>
      </div>

      {feedback && <div role="status" className="rounded-lg border border-border bg-muted/60 px-4 py-2.5 text-sm">{feedback}</div>}

      <div className="grid gap-4 md:grid-cols-2">
        <div className="rounded-xl border border-border bg-card p-5 space-y-3">
          <h3 className="text-sm font-bold">1. Single Company Backup (Isolated)</h3>
          <p className="text-xs text-muted-foreground">
            Exports only the selected company&apos;s workspace rows, bookings, orders, GST invoices, payments, configs, and media file manifest.
          </p>
          <div className="flex flex-wrap gap-2">
            <select
              value={selectedTenantId}
              onChange={(e) => setSelectedTenantId(e.target.value)}
              className="flex-1 rounded-md border border-border bg-background px-3 py-2 text-sm"
            >
              {tenants.map((t) => <option key={t.id} value={t.id}>{t.name} ({t.slug})</option>)}
            </select>
            <button
              type="button"
              disabled={busy || !selectedTenantId}
              onClick={() => void generateBackup('tenant')}
              className="rounded-md bg-[#006B5C] px-4 py-2 text-sm font-semibold text-white hover:opacity-95 disabled:opacity-50"
            >
              Generate Company Backup
            </button>
          </div>
        </div>

        <div className="rounded-xl border border-border bg-card p-5 space-y-3">
          <h3 className="text-sm font-bold">2. Combined Platform-Wide Backup</h3>
          <p className="text-xs text-muted-foreground">
            Creates one sealed archive partitioning <strong>every company inside its own keyed slot</strong> plus plans, flags, CMS, settings, GTM tags &amp; audit metadata.
          </p>
          <button
            type="button"
            disabled={busy}
            onClick={() => void generateBackup('platform')}
            className="rounded-md bg-[#101828] px-4 py-2 text-sm font-semibold text-white hover:bg-[#006B5C] disabled:opacity-50"
          >
            Generate Full Platform Backup
          </button>
        </div>
      </div>

      {restoreTarget && (
        <div role="dialog" aria-modal="true" className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-5">
          <h3 className="text-sm font-bold text-foreground">Confirm Restore: {restoreTarget.tenantName}</h3>
          <p className="mt-1 text-xs text-muted-foreground">
            SHA-256 checksum will be verified before restoring any row. Type{' '}
            <code className="rounded bg-card px-1.5 py-0.5 font-mono font-semibold text-foreground">{expectedRestorePhrase}</code> to proceed.
          </p>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <input
              value={confirmPhrase}
              onChange={(e) => setConfirmPhrase(e.target.value)}
              placeholder={expectedRestorePhrase}
              className="rounded-md border border-border bg-card px-3 py-1.5 font-mono text-sm"
            />
            <button type="button" disabled={busy} onClick={() => void handleRestore()} className="rounded-md bg-[#006B5C] px-3 py-1.5 text-xs font-semibold text-white">
              Verify &amp; Restore
            </button>
            <button type="button" onClick={() => { setRestoreTarget(null); setConfirmPhrase(''); }} className="rounded-md border border-border bg-card px-3 py-1.5 text-xs">
              Cancel
            </button>
          </div>
        </div>
      )}

      <div className="overflow-x-auto rounded-xl border border-border bg-card" tabIndex={0} aria-label="Backup history table">
        <div className="border-b border-border px-4 py-3 text-sm font-bold">Backup History ({backups.length})</div>
        <table className="w-full text-left text-xs">
          <thead className="border-b border-border bg-muted/40 uppercase text-muted-foreground">
            <tr>
              <th className="px-4 py-2.5">Company / Scope</th>
              <th className="px-4 py-2.5">Kind</th>
              <th className="px-4 py-2.5">Records / Media</th>
              <th className="px-4 py-2.5">Size</th>
              <th className="px-4 py-2.5">Status</th>
              <th className="px-4 py-2.5">Created</th>
              <th className="px-4 py-2.5">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border/60">
            {backups.length === 0 ? (
              <tr><td colSpan={7} className="px-4 py-5 text-center text-muted-foreground">No backups generated yet.</td></tr>
            ) : backups.map((b) => (
              <tr key={b.id}>
                <td className="px-4 py-2.5">
                  <p className="font-semibold text-foreground">{b.tenantName}</p>
                  <p className="font-mono text-[10px] text-muted-foreground" title={b.sha256_checksum ?? ''}>
                    SHA-256: {b.sha256_checksum ? `${b.sha256_checksum.slice(0, 14)}…` : '—'}
                  </p>
                </td>
                <td className="px-4 py-2.5 font-mono">{b.backup_kind}</td>
                <td className="px-4 py-2.5 font-mono">{b.record_count} / {b.media_manifest_count}</td>
                <td className="px-4 py-2.5 font-mono">{formatBytes(b.size_bytes)}</td>
                <td className="px-4 py-2.5"><StatusPill status={b.status} /></td>
                <td className="px-4 py-2.5 text-muted-foreground whitespace-nowrap">{formatDateTime(b.created_at)}</td>
                <td className="px-4 py-2.5">
                  <div className="flex flex-wrap gap-1.5">
                    {b.status !== 'failed' && (
                      <>
                        <a
                          href={`/api/admin/backups/${b.id}/download`}
                          className="inline-flex items-center gap-1 rounded border border-border px-2 py-1 hover:bg-muted"
                        >
                          <Download className="h-3 w-3" />
                          Export
                        </a>
                        <button
                          type="button"
                          onClick={() => { setRestoreTarget(b); setConfirmPhrase(''); }}
                          className="inline-flex items-center gap-1 rounded border border-border px-2 py-1 text-[#006B5C] hover:bg-muted"
                        >
                          <RotateCcw className="h-3 w-3" />
                          Restore
                        </button>
                      </>
                    )}
                    <button
                      type="button"
                      onClick={() => void handleDelete(b.id)}
                      className="inline-flex items-center gap-1 rounded border border-border px-2 py-1 text-[#BA1A1A] hover:bg-muted"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="rounded-xl border border-border bg-card p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="flex items-center gap-2 text-sm font-bold"><Clock className="h-4 w-4 text-[#006B5C]" />Automatic Scheduled Backups ({schedules.length})</h3>
          <button
            type="button"
            disabled={busy}
            onClick={() => void runDueSchedules()}
            className="inline-flex items-center gap-1.5 rounded-md border border-border bg-background px-3 py-1.5 text-xs font-medium hover:bg-muted"
          >
            <Play className="h-3.5 w-3.5 text-[#006B5C]" />
            Run Due Schedules Now
          </button>
        </div>

        <form onSubmit={(e) => void createSchedule(e)} className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-7">
          <input required value={schedName} onChange={(e) => setSchedName(e.target.value)} placeholder="Schedule name" className="rounded-md border border-border bg-background px-2.5 py-1.5 text-xs lg:col-span-2" />
          <select value={schedScope} onChange={(e) => setSchedScope(e.target.value as 'tenant' | 'platform')} className="rounded-md border border-border bg-background px-2.5 py-1.5 text-xs">
            <option value="platform">Platform-wide</option>
            <option value="tenant">Single company</option>
          </select>
          {schedScope === 'tenant' && (
            <select required value={schedTenantId} onChange={(e) => setSchedTenantId(e.target.value)} className="rounded-md border border-border bg-background px-2.5 py-1.5 text-xs">
              <option value="">Company...</option>
              {tenants.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select>
          )}
          <select value={schedCadence} onChange={(e) => setSchedCadence(e.target.value as 'daily' | 'weekly' | 'monthly')} className="rounded-md border border-border bg-background px-2.5 py-1.5 text-xs">
            <option value="daily">Daily</option>
            <option value="weekly">Weekly</option>
            <option value="monthly">Monthly</option>
          </select>
          <div className="flex gap-1.5">
            <input type="number" min={0} max={23} value={schedHour} onChange={(e) => setSchedHour(Number(e.target.value))} title="UTC Hour" className="w-16 rounded-md border border-border bg-background px-2 py-1.5 text-xs" />
            <input type="number" min={1} max={365} value={schedRetention} onChange={(e) => setSchedRetention(Number(e.target.value))} title="Keep count" className="w-16 rounded-md border border-border bg-background px-2 py-1.5 text-xs" />
          </div>
          <button type="submit" className="rounded-md bg-[#006B5C] px-3 py-1.5 text-xs font-semibold text-white">Add Schedule</button>
        </form>

        <ul className="divide-y divide-border text-xs">
          {schedules.length === 0 ? <li className="py-2 text-muted-foreground">No automatic schedules configured yet.</li> : schedules.map((s) => (
            <li key={s.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
              <div>
                <p className="font-semibold">{s.name} — <span className="font-normal text-muted-foreground">{s.tenantName}</span></p>
                <p className="font-mono text-[11px] text-muted-foreground">{s.cadence} @ {String(s.hour_utc).padStart(2, '0')}:00 UTC · retain {s.retention_count} · next {formatDateTime(s.next_run_at)}</p>
              </div>
              <div className="flex gap-1.5">
                <button type="button" onClick={() => void fetch('/api/admin/backup-schedules', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: s.id, enabled: !s.enabled }) }).then(() => load())} className="rounded border border-border px-2 py-1">
                  {s.enabled ? 'Pause' : 'Resume'}
                </button>
                <button type="button" onClick={() => void fetch(`/api/admin/backup-schedules?id=${encodeURIComponent(s.id)}`, { method: 'DELETE' }).then(() => load())} className="rounded border border-border px-2 py-1 text-[#BA1A1A]">
                  Delete
                </button>
              </div>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
