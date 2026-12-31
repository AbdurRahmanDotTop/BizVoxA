'use client';

import { useCallback, useEffect, useState } from 'react';
import {
  Building2,
  DatabaseBackup,
  Eye,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { StatusPill, formatBytes, formatDateTime, type TenantRow } from './types';

interface TenantDetail {
  tenant: TenantRow;
  settings: Record<string, unknown> | null;
  workspaces: Array<{ id: string; name: string; slug: string; is_default: boolean }>;
  members: Array<{ id: string; user_id: string; email: string; role: string; is_active: boolean }>;
  subscriptions: Array<{ id: string; plan_id?: string; planName?: string; status: string; billing_interval: string; created_at?: string }>;
  paymentVerifications?: Array<{
    id: string;
    provider: string;
    purpose: string;
    amount_minor: number;
    currency: string;
    status: string;
    offline_reference_note: string | null;
    rejection_reason: string | null;
    planName?: string | null;
    billing_interval?: string | null;
    proofSignedUrl?: string | null;
    created_at: string;
  }>;
  waConnections: Array<{ id: string; waba_id: string; phone_number_id: string; status: string }>;
  paymentConnections: Array<{ id: string; provider: string; environment: string; is_active: boolean }>;
  counts: { bookings: number; orders: number; invoices: number };
  backups: Array<{ id: string; status: string; record_count: number; size_bytes: number; created_at: string }>;
  recentAudit: Array<{ id: string; action: string; created_at: string }>;
}

export function CompaniesPanel({ onBackupCreated }: { onBackupCreated?: () => void }) {
  const [tenants, setTenants] = useState<TenantRow[]>([]);
  const [search, setSearch] = useState('');
  const [feedback, setFeedback] = useState<string | null>(null);
  const [detail, setDetail] = useState<TenantDetail | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<TenantRow | null>(null);
  const [confirmSlug, setConfirmSlug] = useState('');
  const [finalBackup, setFinalBackup] = useState(true);

  const [name, setName] = useState('');
  const [slug, setSlug] = useState('');
  const [email, setEmail] = useState('');
  const [isAgency, setIsAgency] = useState(false);
  const [demoMode, setDemoMode] = useState(false);

  const load = useCallback(async (query = '') => {
    try {
      const res = await fetch(`/api/admin/tenants?q=${encodeURIComponent(query)}`, { cache: 'no-store' });
      const body = (await res.json()) as { data?: TenantRow[]; error?: string };
      if (!res.ok) {
        setFeedback(body.error ?? 'Could not load companies.');
        return;
      }
      setTenants(body.data ?? []);
    } catch {
      setFeedback('Network error loading companies.');
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    async function init() {
      try {
        const res = await fetch('/api/admin/tenants', { cache: 'no-store' });
        const body = (await res.json()) as { data?: TenantRow[] };
        if (!cancelled && res.ok) setTenants(body.data ?? []);
      } catch {
        if (!cancelled) setFeedback('Could not load companies.');
      }
    }
    void init();
    return () => {
      cancelled = true;
    };
  }, []);

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    setFeedback(null);
    const res = await fetch('/api/admin/tenants', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name, slug, businessEmail: email, isAgency, demoMode }),
    });
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    if (!res.ok) {
      setFeedback(body.error ?? 'Could not create company.');
      return;
    }
    setName('');
    setSlug('');
    setEmail('');
    setIsAgency(false);
    setDemoMode(false);
    setFeedback('Company created with default workspace & settings.');
    await load(search);
  }

  async function handleStatus(t: TenantRow, status: string) {
    setFeedback(null);
    const res = await fetch(`/api/admin/tenants/${t.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ status }),
    });
    if (!res.ok) {
      setFeedback('Could not update company status.');
      return;
    }
    setFeedback(`${t.name} marked as ${status}.`);
    await load(search);
    if (detail?.tenant.id === t.id) await openDetail(t.id);
  }

  async function openDetail(id: string) {
    setFeedback(null);
    const res = await fetch(`/api/admin/tenants/${id}`, { cache: 'no-store' });
    const body = (await res.json()) as { data?: TenantDetail; error?: string };
    if (!res.ok || !body.data) {
      setFeedback(body.error ?? 'Could not load company profile.');
      return;
    }
    setDetail(body.data);
  }

  async function handleQuickBackup(t: TenantRow) {
    setFeedback(`Generating complete backup for ${t.name}...`);
    const res = await fetch('/api/admin/backups', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ scope: 'tenant', tenantId: t.id }),
    });
    const body = (await res.json().catch(() => ({}))) as { error?: string; data?: { record_count?: number } };
    if (!res.ok) {
      setFeedback(body.error ?? 'Backup failed.');
      return;
    }
    setFeedback(`Backup completed for ${t.name} (${body.data?.record_count ?? 0} records). Check Backups & Recovery tab.`);
    await load(search);
    if (detail?.tenant.id === t.id) await openDetail(t.id);
    onBackupCreated?.();
  }

  async function handleDelete() {
    if (!deleteTarget) return;
    setFeedback(null);
    const res = await fetch(`/api/admin/tenants/${deleteTarget.id}`, {
      method: 'DELETE',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ confirmSlug, createFinalBackup: finalBackup }),
    });
    const body = (await res.json().catch(() => ({}))) as { error?: string; finalBackupId?: string | null };
    if (!res.ok) {
      setFeedback(body.error ?? 'Could not delete company.');
      return;
    }
    setFeedback(
      `Company "${deleteTarget.slug}" deleted.${body.finalBackupId ? ` Safety backup saved (${body.finalBackupId.slice(0, 8)}).` : ''}`
    );
    setDeleteTarget(null);
    setConfirmSlug('');
    if (detail?.tenant.id === deleteTarget.id) setDetail(null);
    await load(search);
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 text-lg font-bold text-foreground">
            <Building2 className="h-5 w-5 text-[#006B5C]" aria-hidden="true" />
            Companies / Tenants Directory ({tenants.length})
          </h2>
          <p className="text-sm text-muted-foreground">
            Create, inspect, update, suspend, backup, or safely delete any registered company workspace.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <div className="relative">
            <Search className="pointer-events-none absolute top-2.5 left-2.5 h-3.5 w-3.5 text-muted-foreground" />
            <input
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                void load(e.target.value);
              }}
              placeholder="Search name or slug..."
              className="rounded-lg border border-border bg-card py-1.5 pr-3 pl-8 text-sm text-foreground"
            />
          </div>
          <button
            type="button"
            onClick={() => void load(search)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-card px-3 py-1.5 text-xs font-medium hover:bg-muted"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Refresh
          </button>
        </div>
      </div>

      {feedback && (
        <div role="status" className="rounded-lg border border-border bg-muted/60 px-4 py-2.5 text-sm text-foreground">
          {feedback}
        </div>
      )}

      <form onSubmit={(e) => void handleCreate(e)} className="grid gap-3 rounded-xl border border-border bg-card p-5 sm:grid-cols-2 lg:grid-cols-4">
        <div className="sm:col-span-2 lg:col-span-4">
          <h3 className="flex items-center gap-1.5 text-sm font-bold text-foreground">
            <Plus className="h-4 w-4 text-[#006B5C]" />
            Register New Company / Tenant
          </h3>
        </div>
        <label className="text-xs font-medium text-foreground">
          Company Name
          <input
            required
            minLength={2}
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Acme Healthcare Pvt Ltd"
            className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm"
          />
        </label>
        <label className="text-xs font-medium text-foreground">
          Unique Slug
          <input
            required
            pattern="^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$"
            value={slug}
            onChange={(e) => setSlug(e.target.value.toLowerCase())}
            placeholder="acme-healthcare"
            className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 font-mono text-sm"
          />
        </label>
        <label className="text-xs font-medium text-foreground">
          Business Email
          <input
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="ops@company.in"
            className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm"
          />
        </label>
        <div className="flex flex-col justify-end gap-2">
          <div className="flex items-center gap-4 text-xs">
            <label className="inline-flex items-center gap-1.5">
              <input type="checkbox" checked={isAgency} onChange={(e) => setIsAgency(e.target.checked)} />
              Agency
            </label>
            <label className="inline-flex items-center gap-1.5">
              <input type="checkbox" checked={demoMode} onChange={(e) => setDemoMode(e.target.checked)} />
              Demo
            </label>
          </div>
          <button
            type="submit"
            className="rounded-md bg-[#006B5C] px-4 py-2 text-sm font-semibold text-white hover:opacity-95"
          >
            Create company
          </button>
        </div>
      </form>

      <div className="overflow-x-auto rounded-xl border border-border bg-card" tabIndex={0} aria-label="Registered companies table">
        <table className="w-full text-left text-sm">
          <thead className="border-b border-border bg-muted/40 text-xs uppercase text-muted-foreground">
            <tr>
              <th className="px-4 py-3">Company</th>
              <th className="px-4 py-3">Plan</th>
              <th className="px-4 py-3">Email</th>
              <th className="px-4 py-3">Payment</th>
              <th className="px-4 py-3">Activation</th>
              <th className="px-4 py-3">Users</th>
              <th className="px-4 py-3">Backups</th>
              <th className="px-4 py-3">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border/70">
            {tenants.length === 0 ? (
              <tr>
                <td colSpan={8} className="px-4 py-6 text-center text-muted-foreground">
                  No companies found.
                </td>
              </tr>
            ) : (
              tenants.map((t) => (
                <tr key={t.id}>
                  <td className="px-4 py-3">
                    <p className="font-semibold text-foreground">{t.name}</p>
                    <p className="font-mono text-xs text-muted-foreground">{t.slug}{t.is_agency ? ' · Agency' : ''}{t.demo_mode ? ' · Demo' : ''}</p>
                  </td>
                  <td className="px-4 py-3 text-xs">
                    <p className="font-semibold text-foreground">{t.subscription?.planName ?? t.selectedPlanName ?? 'Unassigned'}</p>
                    {t.subscription && <p className="text-[11px] text-muted-foreground">{t.subscription.billing_interval} · {t.subscription.status}</p>}
                  </td>
                  <td className="px-4 py-3"><StatusPill status={t.email_verified ? 'verified' : 'pending_email'} /></td>
                  <td className="px-4 py-3"><StatusPill status={t.payment_verification_status ?? 'not_started'} /></td>
                  <td className="px-4 py-3">
                    <StatusPill status={t.account_activation_status ?? t.status} />
                    {t.activation_rejection_reason && (
                      <p className="mt-0.5 max-w-[160px] truncate text-[10px] text-[#BA1A1A]" title={t.activation_rejection_reason}>
                        {t.activation_rejection_reason}
                      </p>
                    )}
                  </td>
                  <td className="px-4 py-3 font-mono text-xs">{t.memberCount ?? 0}</td>
                  <td className="px-4 py-3">
                    <p className="font-mono text-xs">{t.backupCount ?? 0}</p>
                    {t.lastBackupAt && (
                      <p className="text-[11px] text-muted-foreground">{formatDateTime(t.lastBackupAt)}</p>
                    )}
                  </td>
                  <td className="px-4 py-3">
                    <div className="flex flex-wrap gap-1.5">
                      <button
                        type="button"
                        onClick={() => void openDetail(t.id)}
                        className="inline-flex items-center gap-1 rounded border border-border px-2 py-1 text-xs hover:bg-muted"
                      >
                        <Eye className="h-3 w-3" />
                        View
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleQuickBackup(t)}
                        className="inline-flex items-center gap-1 rounded border border-border px-2 py-1 text-xs text-[#006B5C] hover:bg-muted"
                      >
                        <DatabaseBackup className="h-3 w-3" />
                        Backup
                      </button>
                      {t.status === 'suspended' ? (
                        <button
                          type="button"
                          onClick={() => void handleStatus(t, 'active')}
                          className="rounded border border-border px-2 py-1 text-xs hover:bg-muted"
                        >
                          Activate
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => void handleStatus(t, 'suspended')}
                          className="rounded border border-border px-2 py-1 text-xs hover:bg-muted"
                        >
                          Suspend
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          setDeleteTarget(t);
                          setConfirmSlug('');
                        }}
                        className="inline-flex items-center gap-1 rounded border border-border px-2 py-1 text-xs text-[#BA1A1A] hover:bg-muted"
                      >
                        <Trash2 className="h-3 w-3" />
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

      {deleteTarget && (
        <div role="dialog" aria-modal="true" className="rounded-xl border border-[#BA1A1A]/40 bg-[#FFEDE9] p-5 text-[#5D1807]">
          <h3 className="text-sm font-bold">Confirm Company Deletion: {deleteTarget.name}</h3>
          <p className="mt-1 text-xs">
            Type <code className="rounded bg-white/80 px-1 font-mono font-semibold">{deleteTarget.slug}</code> to confirm.
          </p>
          <div className="mt-3 flex flex-wrap items-center gap-3">
            <input
              value={confirmSlug}
              onChange={(e) => setConfirmSlug(e.target.value)}
              placeholder={deleteTarget.slug}
              className="rounded-md border border-[#9A4430]/40 bg-white px-3 py-1.5 font-mono text-sm text-[#101828]"
            />
            <label className="inline-flex items-center gap-1.5 text-xs font-medium">
              <input type="checkbox" checked={finalBackup} onChange={(e) => setFinalBackup(e.target.checked)} />
              Save final safety backup first (recommended)
            </label>
            <button
              type="button"
              onClick={() => void handleDelete()}
              className="rounded-md bg-[#BA1A1A] px-3 py-1.5 text-xs font-semibold text-white"
            >
              Permanently Delete
            </button>
            <button
              type="button"
              onClick={() => setDeleteTarget(null)}
              className="rounded-md border border-[#9A4430]/40 bg-white px-3 py-1.5 text-xs text-[#101828]"
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {detail && (
        <div className="rounded-xl border border-border bg-card p-6">
          <div className="flex items-start justify-between gap-4">
            <div>
              <h3 className="text-lg font-bold text-foreground">{detail.tenant.name}</h3>
              <p className="font-mono text-xs text-muted-foreground">
                {detail.tenant.slug} · ID {detail.tenant.id}
              </p>
            </div>
            <button
              type="button"
              aria-label="Close company details"
              onClick={() => setDetail(null)}
              className="rounded-md border border-border p-1.5 hover:bg-muted"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          <div className="mt-4 grid gap-3 sm:grid-cols-4">
            <div className="rounded-lg border border-border p-3">
              <p className="text-xs text-muted-foreground">Members</p>
              <p className="text-lg font-bold">{detail.members.length}</p>
            </div>
            <div className="rounded-lg border border-border p-3">
              <p className="text-xs text-muted-foreground">Bookings</p>
              <p className="text-lg font-bold">{detail.counts.bookings}</p>
            </div>
            <div className="rounded-lg border border-border p-3">
              <p className="text-xs text-muted-foreground">Orders</p>
              <p className="text-lg font-bold">{detail.counts.orders}</p>
            </div>
            <div className="rounded-lg border border-border p-3">
              <p className="text-xs text-muted-foreground">GST Invoices</p>
              <p className="text-lg font-bold">{detail.counts.invoices}</p>
            </div>
          </div>
          <div className="mt-5 grid gap-4 md:grid-cols-3">
            <div>
              <h4 className="text-xs font-bold uppercase text-muted-foreground">Users &amp; Roles</h4>
              <ul className="mt-2 divide-y divide-border text-xs">
                {detail.members.map((m) => (
                  <li key={m.id} className="flex items-center justify-between py-1.5">
                    <span className="truncate font-mono">{m.email}</span>
                    <span className="rounded bg-muted px-1.5 py-0.5 font-semibold">{m.role}</span>
                  </li>
                ))}
                {detail.members.length === 0 && <li className="py-2 text-muted-foreground">No members assigned.</li>}
              </ul>
            </div>
            <div>
              <h4 className="text-xs font-bold uppercase text-muted-foreground">Subscription History</h4>
              <ul className="mt-2 divide-y divide-border text-xs">
                {detail.subscriptions.map((s) => (
                  <li key={s.id} className="flex items-center justify-between py-1.5">
                    <span>{s.planName ?? s.plan_id ?? 'Plan'} · {s.billing_interval}</span>
                    <StatusPill status={s.status} />
                  </li>
                ))}
                {detail.subscriptions.length === 0 && <li className="py-2 text-muted-foreground">No subscriptions yet.</li>}
              </ul>
              {detail.tenant.activation_rejection_reason && (
                <p className="mt-2 rounded bg-[#FFEDE9] p-2 text-[11px] text-[#5D1807]">
                  Last rejection reason: {detail.tenant.activation_rejection_reason}
                </p>
              )}
            </div>
            <div>
              <h4 className="text-xs font-bold uppercase text-muted-foreground">Recent Company Backups</h4>
              <ul className="mt-2 divide-y divide-border text-xs">
                {detail.backups.map((b) => (
                  <li key={b.id} className="flex items-center justify-between py-1.5">
                    <span>{formatDateTime(b.created_at)} · {b.record_count} rows · {formatBytes(b.size_bytes)}</span>
                    <StatusPill status={b.status} />
                  </li>
                ))}
                {detail.backups.length === 0 && <li className="py-2 text-muted-foreground">No backups yet.</li>}
              </ul>
            </div>
          </div>
          {(detail.paymentVerifications?.length ?? 0) > 0 && (
            <div className="mt-5 rounded-xl border border-amber-500/30 bg-amber-500/5 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h4 className="text-xs font-bold uppercase text-foreground">
                  Submitted Payment Verifications ({detail.paymentVerifications?.length ?? 0})
                </h4>
                <a href="/admin?tab=platform-gateways" className="text-xs font-semibold text-[#006B5C] hover:underline">
                  Manage All Approvals →
                </a>
              </div>
              <ul className="mt-2 divide-y divide-border text-xs">
                {(detail.paymentVerifications ?? []).map((pv) => (
                  <li key={pv.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                    <div>
                      <p className="font-semibold">
                        {pv.planName ?? 'Plan'} ({pv.billing_interval ?? 'monthly'}) · {pv.currency} {(Number(pv.amount_minor) / 100).toFixed(2)} · <span className="font-mono">{pv.provider}</span>
                      </p>
                      <p className="text-[11px] text-muted-foreground">
                        UTR: {pv.offline_reference_note || '—'} · {formatDateTime(pv.created_at)}
                      </p>
                      {pv.rejection_reason && (
                        <p className="text-[11px] text-[#BA1A1A]">Reason: {pv.rejection_reason}</p>
                      )}
                    </div>
                    <div className="flex items-center gap-2">
                      {pv.proofSignedUrl && (
                        <a href={pv.proofSignedUrl} target="_blank" rel="noopener noreferrer" className="font-semibold text-[#006B5C] underline">
                          Proof
                        </a>
                      )}
                      <StatusPill status={pv.status} />
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
