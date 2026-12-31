'use client';

import { useCallback, useEffect, useState } from 'react';
import { LifeBuoy, Loader2, Pencil, Plug, RefreshCw, ScrollText, Trash2, X } from 'lucide-react';
import { AdminFeedbackBanner, ConfirmActionBar, readApiJson, useAdminAction } from './admin-ui';
import { StatusPill, formatDateTime, type TenantRow } from './types';

interface WaRow { id: string; tenantName: string; waba_id: string; phone_number_id: string; status: string; is_coexistence: boolean; }
interface PayRow { id: string; tenantName: string; provider: string; environment: string; display_label: string; is_active: boolean; }
interface ChRow { id: string; tenantName: string; channel: string; status: string; }
interface CalRow { id: string; tenantName: string; provider: string; external_account_email: string | null; status: string; }

export function IntegrationsPanel() {
  const [wa, setWa] = useState<WaRow[]>([]);
  const [pay, setPay] = useState<PayRow[]>([]);
  const [ch, setCh] = useState<ChRow[]>([]);
  const [cal, setCal] = useState<CalRow[]>([]);
  const [initialLoading, setInitialLoading] = useState(true);
  const [confirmDelete, setConfirmDelete] = useState<{ kind: 'whatsapp' | 'payment' | 'channel' | 'calendar'; id: string; label: string } | null>(null);
  const { busyKey, isBusy, feedback, setFeedback, clearFeedback, runAction } = useAdminAction();

  const fetchAll = useCallback(async () => {
    const res = await fetch('/api/admin/integrations', { cache: 'no-store' });
    const b = await readApiJson<{ whatsapp?: WaRow[]; payments?: PayRow[]; channels?: ChRow[]; calendars?: CalRow[]; error?: string }>(
      res,
      'Could not load integrations'
    );
    setWa(b.whatsapp ?? []);
    setPay(b.payments ?? []);
    setCh(b.channels ?? []);
    setCal(b.calendars ?? []);
  }, []);

  useEffect(() => {
    let cancelled = false;
    async function init() {
      try {
        const res = await fetch('/api/admin/integrations', { cache: 'no-store' });
        const b = await readApiJson<{ whatsapp?: WaRow[]; payments?: PayRow[]; channels?: ChRow[]; calendars?: CalRow[]; error?: string }>(
          res,
          'Could not load integrations'
        );
        if (!cancelled) {
          setWa(b.whatsapp ?? []);
          setPay(b.payments ?? []);
          setCh(b.channels ?? []);
          setCal(b.calendars ?? []);
        }
      } catch (err) {
        if (!cancelled) setFeedback({ tone: 'err', text: err instanceof Error ? err.message : 'Could not load integrations.' });
      } finally {
        if (!cancelled) setInitialLoading(false);
      }
    }
    void init();
    return () => { cancelled = true; };
  }, [setFeedback]);

  async function toggle(kind: 'whatsapp' | 'payment' | 'channel', id: string, active: boolean) {
    await runAction(
      `int:${kind}:${id}`,
      `${active ? 'Enabling' : 'Disabling'} ${kind} connection...`,
      async () => {
        const res = await fetch('/api/admin/integrations', {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ kind, id, active }),
        });
        await readApiJson(res, 'Could not update connection');
        await fetchAll();
      },
      `${kind} connection ${active ? 'enabled' : 'disabled'}.`
    );
  }

  async function handleDelete() {
    if (!confirmDelete) return;
    const { kind, id, label } = confirmDelete;
    const ok = await runAction(
      `int:del:${id}`,
      `Removing ${label}...`,
      async () => {
        const res = await fetch(`/api/admin/integrations?kind=${encodeURIComponent(kind)}&id=${encodeURIComponent(id)}`, { method: 'DELETE' });
        await readApiJson(res, 'Could not delete integration connection');
        await fetchAll();
        return true;
      },
      `Removed ${label}.`
    );
    if (ok) setConfirmDelete(null);
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="flex items-center gap-2 text-lg font-bold"><Plug className="h-5 w-5 text-[#006B5C]" aria-hidden="true" />Connected Services &amp; Integrations</h2>
          <p className="text-sm text-muted-foreground">Metadata only — zero plaintext tokens or gateway secrets are ever exposed.</p>
        </div>
        <button
          type="button"
          disabled={isBusy}
          onClick={() => void runAction('refresh', 'Loading connected integrations...', fetchAll, 'Integrations refreshed.')}
          className="inline-flex items-center gap-1 rounded-lg border border-border bg-card px-3 py-1.5 text-xs hover:bg-muted disabled:opacity-60"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${busyKey === 'refresh' ? 'animate-spin' : ''}`} aria-hidden="true" />
          Refresh
        </button>
      </div>

      <AdminFeedbackBanner feedback={feedback} onDismiss={clearFeedback} />
      {initialLoading && <p className="text-sm text-muted-foreground">Loading integrations...</p>}

      {confirmDelete && (
        <ConfirmActionBar
          title={`Remove Integration: ${confirmDelete.label}`}
          description="This permanently disconnects this metadata record for the owning tenant. Action is logged."
          confirmLabel="Disconnect & Delete"
          busy={busyKey === `int:del:${confirmDelete.id}`}
          onConfirm={() => void handleDelete()}
          onCancel={() => setConfirmDelete(null)}
        />
      )}

      <div className="grid gap-6 md:grid-cols-2">
        <div className="rounded-xl border border-border bg-card p-5">
          <h3 className="text-sm font-bold">WhatsApp Cloud API ({wa.length})</h3>
          <ul className="mt-3 divide-y divide-border text-xs">
            {wa.length === 0 ? <li className="py-3 text-muted-foreground">No WABA connections yet.</li> : wa.map((w) => (
              <li key={w.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                <div><p className="font-semibold">{w.tenantName}</p><p className="font-mono text-[11px] text-muted-foreground">{w.phone_number_id} · {w.status}</p></div>
                <div className="flex gap-1.5">
                  <button type="button" disabled={isBusy} onClick={() => void toggle('whatsapp', w.id, w.status !== 'connected')} className="rounded border border-border px-2 py-1 hover:bg-muted">{w.status === 'connected' ? 'Restrict' : 'Enable'}</button>
                  <button type="button" disabled={isBusy} aria-label={`Delete WABA ${w.phone_number_id}`} onClick={() => setConfirmDelete({ kind: 'whatsapp', id: w.id, label: `WABA ${w.phone_number_id}` })} className="rounded border border-border p-1 text-[#BA1A1A] hover:bg-muted"><Trash2 className="h-3.5 w-3.5" aria-hidden="true" /></button>
                </div>
              </li>
            ))}
          </ul>
        </div>
        <div className="rounded-xl border border-border bg-card p-5">
          <h3 className="text-sm font-bold">Tenant Payment Gateways ({pay.length})</h3>
          <ul className="mt-3 divide-y divide-border text-xs">
            {pay.length === 0 ? <li className="py-3 text-muted-foreground">No gateway accounts connected yet.</li> : pay.map((p) => (
              <li key={p.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                <div><p className="font-semibold">{p.tenantName}</p><p className="font-mono text-[11px] text-muted-foreground">{p.provider} · {p.environment}</p></div>
                <div className="flex gap-1.5">
                  <button type="button" disabled={isBusy} onClick={() => void toggle('payment', p.id, !p.is_active)} className="rounded border border-border px-2 py-1 hover:bg-muted">{p.is_active ? 'Disable' : 'Enable'}</button>
                  <button type="button" disabled={isBusy} aria-label={`Delete gateway ${p.provider}`} onClick={() => setConfirmDelete({ kind: 'payment', id: p.id, label: `${p.tenantName} ${p.provider}` })} className="rounded border border-border p-1 text-[#BA1A1A] hover:bg-muted"><Trash2 className="h-3.5 w-3.5" aria-hidden="true" /></button>
                </div>
              </li>
            ))}
          </ul>
        </div>
        <div className="rounded-xl border border-border bg-card p-5">
          <h3 className="text-sm font-bold">Other Channels ({ch.length})</h3>
          <ul className="mt-3 divide-y divide-border text-xs">
            {ch.length === 0 ? <li className="py-3 text-muted-foreground">No extra channels connected yet.</li> : ch.map((c) => (
              <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                <div><p className="font-semibold">{c.tenantName}</p><p className="font-mono text-[11px] text-muted-foreground">{c.channel} · {c.status}</p></div>
                <div className="flex gap-1.5">
                  <button type="button" disabled={isBusy} onClick={() => void toggle('channel', c.id, c.status !== 'connected')} className="rounded border border-border px-2 py-1 hover:bg-muted">{c.status === 'connected' ? 'Disable' : 'Enable'}</button>
                  <button type="button" disabled={isBusy} aria-label={`Delete channel ${c.channel}`} onClick={() => setConfirmDelete({ kind: 'channel', id: c.id, label: `${c.tenantName} ${c.channel}` })} className="rounded border border-border p-1 text-[#BA1A1A] hover:bg-muted"><Trash2 className="h-3.5 w-3.5" aria-hidden="true" /></button>
                </div>
              </li>
            ))}
          </ul>
        </div>
        <div className="rounded-xl border border-border bg-card p-5">
          <h3 className="text-sm font-bold">Calendar / Meeting Sync ({cal.length})</h3>
          <ul className="mt-3 divide-y divide-border text-xs">
            {cal.length === 0 ? <li className="py-3 text-muted-foreground">No calendar integrations connected yet.</li> : cal.map((m) => (
              <li key={m.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                <div><p className="font-semibold">{m.tenantName}</p><p className="font-mono text-[11px] text-muted-foreground">{m.provider} · {m.external_account_email ?? m.status}</p></div>
                <button type="button" disabled={isBusy} aria-label={`Delete calendar ${m.provider}`} onClick={() => setConfirmDelete({ kind: 'calendar', id: m.id, label: `${m.tenantName} ${m.provider}` })} className="rounded border border-border p-1 text-[#BA1A1A] hover:bg-muted"><Trash2 className="h-3.5 w-3.5" aria-hidden="true" /></button>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </div>
  );
}

interface SessionRow { id: string; tenantName: string; reason: string; read_only: boolean; expires_at: string; ended_at: string | null; }
interface InquiryRow { id: string; kind: string; name: string; email: string; company: string | null; message: string | null; status: string; created_at: string; }

export function SupportInquiriesPanel() {
  const [sessions, setSessions] = useState<SessionRow[]>([]);
  const [inquiries, setInquiries] = useState<InquiryRow[]>([]);
  const [tenants, setTenants] = useState<TenantRow[]>([]);
  const [initialLoading, setInitialLoading] = useState(true);
  const { busyKey, isBusy, feedback, setFeedback, clearFeedback, runAction } = useAdminAction();

  const [tenantId, setTenantId] = useState('');
  const [reason, setReason] = useState('');
  const [duration, setDuration] = useState(30);
  const [confirmDeleteSession, setConfirmDeleteSession] = useState<SessionRow | null>(null);

  const [editInquiry, setEditInquiry] = useState<InquiryRow | null>(null);
  const [editInqName, setEditInqName] = useState('');
  const [editInqCompany, setEditInqCompany] = useState('');
  const [editInqMessage, setEditInqMessage] = useState('');
  const [editInqStatus, setEditInqStatus] = useState('new');
  const [confirmDeleteInquiry, setConfirmDeleteInquiry] = useState<InquiryRow | null>(null);

  const fetchAll = useCallback(async () => {
    const [sRes, iRes, tRes] = await Promise.all([
      fetch('/api/admin/support-sessions', { cache: 'no-store' }),
      fetch('/api/admin/inquiries', { cache: 'no-store' }),
      fetch('/api/admin/tenants', { cache: 'no-store' }),
    ]);
    const sBody = await readApiJson<{ data?: SessionRow[]; error?: string }>(sRes, 'Could not load support sessions');
    const iBody = await readApiJson<{ data?: InquiryRow[]; error?: string }>(iRes, 'Could not load inquiries');
    const tBody = await readApiJson<{ data?: TenantRow[]; error?: string }>(tRes, 'Could not load companies');
    setSessions(sBody.data ?? []);
    setInquiries(iBody.data ?? []);
    setTenants(tBody.data ?? []);
  }, []);

  useEffect(() => {
    let cancelled = false;
    async function init() {
      try {
        const [sRes, iRes, tRes] = await Promise.all([
          fetch('/api/admin/support-sessions', { cache: 'no-store' }),
          fetch('/api/admin/inquiries', { cache: 'no-store' }),
          fetch('/api/admin/tenants', { cache: 'no-store' }),
        ]);
        if (cancelled) return;
        const sBody = await readApiJson<{ data?: SessionRow[]; error?: string }>(sRes, 'Could not load support sessions');
        const iBody = await readApiJson<{ data?: InquiryRow[]; error?: string }>(iRes, 'Could not load inquiries');
        const tBody = await readApiJson<{ data?: TenantRow[]; error?: string }>(tRes, 'Could not load companies');
        if (!cancelled) {
          setSessions(sBody.data ?? []);
          setInquiries(iBody.data ?? []);
          setTenants(tBody.data ?? []);
        }
      } catch (err) {
        if (!cancelled) setFeedback({ tone: 'err', text: err instanceof Error ? err.message : 'Failed to load support data.' });
      } finally {
        if (!cancelled) setInitialLoading(false);
      }
    }
    void init();
    return () => { cancelled = true; };
  }, [setFeedback]);

  async function startSession(e: React.FormEvent) {
    e.preventDefault();
    const ok = await runAction(
      'support:start',
      'Starting time-boxed read-only support session...',
      async () => {
        const res = await fetch('/api/admin/support-sessions', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ tenantId, reason, durationMinutes: Number(duration) }),
        });
        await readApiJson(res, 'Could not start support session');
        await fetchAll();
        return true;
      },
      'Time-boxed read-only support session logged.'
    );
    if (ok) setReason('');
  }

  async function endSession(id: string) {
    await runAction(
      `support:end:${id}`,
      'Ending support session...',
      async () => {
        const res = await fetch('/api/admin/support-sessions', {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ id }),
        });
        await readApiJson(res, 'Could not end support session');
        await fetchAll();
      },
      'Support session ended.'
    );
  }

  async function confirmDeleteSessionAction() {
    if (!confirmDeleteSession) return;
    const id = confirmDeleteSession.id;
    const ok = await runAction(
      `support:del:${id}`,
      'Deleting support session record...',
      async () => {
        const res = await fetch(`/api/admin/support-sessions?id=${encodeURIComponent(id)}`, { method: 'DELETE' });
        await readApiJson(res, 'Could not delete support session');
        await fetchAll();
        return true;
      },
      'Support session deleted.'
    );
    if (ok) setConfirmDeleteSession(null);
  }

  async function updateInquiryStatus(q: InquiryRow, status: string) {
    await runAction(
      `inq:status:${q.id}`,
      `Updating inquiry status for ${q.name}...`,
      async () => {
        const res = await fetch('/api/admin/inquiries', {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ id: q.id, status }),
        });
        await readApiJson(res, 'Could not update inquiry status');
        await fetchAll();
      },
      `Inquiry for ${q.name} marked "${status}".`
    );
  }

  async function saveInquiryEdit(e: React.FormEvent) {
    e.preventDefault();
    if (!editInquiry) return;
    const ok = await runAction(
      'inq:edit',
      `Saving changes for inquiry ${editInquiry.name}...`,
      async () => {
        const res = await fetch('/api/admin/inquiries', {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            id: editInquiry.id,
            name: editInqName.trim(),
            company: editInqCompany.trim() || null,
            message: editInqMessage.trim() || null,
            status: editInqStatus,
          }),
        });
        await readApiJson(res, 'Could not update inquiry');
        await fetchAll();
        return true;
      },
      `Inquiry for ${editInqName.trim()} updated.`
    );
    if (ok) setEditInquiry(null);
  }

  async function confirmDeleteInquiryAction() {
    if (!confirmDeleteInquiry) return;
    const target = confirmDeleteInquiry;
    const ok = await runAction(
      `inq:del:${target.id}`,
      `Deleting inquiry from ${target.name}...`,
      async () => {
        const res = await fetch(`/api/admin/inquiries?id=${encodeURIComponent(target.id)}`, { method: 'DELETE' });
        await readApiJson(res, 'Could not delete inquiry');
        await fetchAll();
        return true;
      },
      `Inquiry from ${target.name} deleted.`
    );
    if (ok) setConfirmDeleteInquiry(null);
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 text-lg font-bold">
          <LifeBuoy className="h-5 w-5 text-[#006B5C]" aria-hidden="true" />
          Support Sessions &amp; Public Inquiries (Full CRUD)
        </h2>
        <button
          type="button"
          disabled={isBusy}
          onClick={() => void runAction('refresh', 'Loading support sessions and inquiries...', fetchAll, 'Support data refreshed.')}
          className="inline-flex items-center gap-1 rounded-lg border border-border bg-card px-3 py-1.5 text-xs hover:bg-muted disabled:opacity-60"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${busyKey === 'refresh' ? 'animate-spin' : ''}`} aria-hidden="true" />
          Refresh
        </button>
      </div>

      <AdminFeedbackBanner feedback={feedback} onDismiss={clearFeedback} />
      {initialLoading && <p className="text-sm text-muted-foreground">Loading support records...</p>}

      <div className="space-y-4 rounded-xl border border-border bg-card p-5">
        <h3 className="text-sm font-bold">Time-Boxed Read-Only Support Sessions (max 60 mins)</h3>
        <form onSubmit={(e) => void startSession(e)} className="grid gap-3 md:grid-cols-4">
          <select aria-label="Support session company" required value={tenantId} onChange={(e) => setTenantId(e.target.value)} className="rounded-md border border-border bg-background px-3 py-2 text-xs">
            <option value="">Select company...</option>
            {tenants.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </select>
          <input required minLength={10} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Ticket / reason (min 10 chars)" className="rounded-md border border-border bg-background px-3 py-2 text-xs md:col-span-2" />
          <div className="flex gap-2">
            <input aria-label="Support session duration in minutes" type="number" min={5} max={60} value={duration} onChange={(e) => setDuration(Number(e.target.value))} className="w-20 rounded-md border border-border bg-background px-2 py-2 text-xs" />
            <button type="submit" disabled={isBusy} className="flex-1 inline-flex items-center justify-center gap-1 rounded-md bg-[#006B5C] px-3 py-2 text-xs font-semibold text-white disabled:opacity-60">
              {busyKey === 'support:start' && <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />}
              Start RO
            </button>
          </div>
        </form>
        {confirmDeleteSession && (
          <ConfirmActionBar
            title={`Delete Support Session (${confirmDeleteSession.tenantName})`}
            description="Audit logs remain immutable; this removes the support session record from the operational list."
            busy={busyKey === `support:del:${confirmDeleteSession.id}`}
            onConfirm={() => void confirmDeleteSessionAction()}
            onCancel={() => setConfirmDeleteSession(null)}
          />
        )}
        <ul className="divide-y divide-border text-xs">
          {sessions.length === 0 ? <li className="py-2 text-muted-foreground">No support sessions recorded.</li> : sessions.map((s) => (
            <li key={s.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
              <div><p className="font-semibold">{s.tenantName}</p><p className="text-muted-foreground">{s.reason} · expires {formatDateTime(s.expires_at)}</p></div>
              <div className="flex items-center gap-1.5">
                {s.ended_at ? <StatusPill status="closed" /> : (
                  <button type="button" disabled={isBusy} onClick={() => void endSession(s.id)} className="rounded border border-border px-2 py-1 text-xs hover:bg-muted">End now</button>
                )}
                <button type="button" disabled={isBusy} aria-label={`Delete support session ${s.id}`} onClick={() => setConfirmDeleteSession(s)} className="rounded border border-border p-1 text-[#BA1A1A] hover:bg-muted">
                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </div>
            </li>
          ))}
        </ul>
      </div>

      {editInquiry && (
        <form onSubmit={(e) => void saveInquiryEdit(e)} className="space-y-3 rounded-xl border border-[#006B5C]/40 bg-card p-5">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-bold text-[#006B5C]">Inspect / Edit Inquiry: {editInquiry.email}</h3>
            <button type="button" onClick={() => setEditInquiry(null)} aria-label="Close inquiry editor" className="rounded p-1 hover:bg-muted"><X className="h-4 w-4" /></button>
          </div>
          <div className="grid gap-3 sm:grid-cols-3">
            <label className="text-xs font-medium">Name<input required minLength={2} value={editInqName} onChange={(e) => setEditInqName(e.target.value)} className="mt-1 w-full rounded border border-border bg-background px-2.5 py-1.5 text-xs" /></label>
            <label className="text-xs font-medium">Company<input value={editInqCompany} onChange={(e) => setEditInqCompany(e.target.value)} className="mt-1 w-full rounded border border-border bg-background px-2.5 py-1.5 text-xs" /></label>
            <label className="text-xs font-medium">Status
              <select value={editInqStatus} onChange={(e) => setEditInqStatus(e.target.value)} className="mt-1 w-full rounded border border-border bg-background px-2.5 py-1.5 text-xs">
                {['new', 'contacted', 'scheduled', 'closed', 'spam'].map((st) => <option key={st} value={st}>{st}</option>)}
              </select>
            </label>
          </div>
          <label className="block text-xs font-medium">Message / Notes
            <textarea rows={3} value={editInqMessage} onChange={(e) => setEditInqMessage(e.target.value)} className="mt-1 w-full rounded border border-border bg-background p-2 text-xs" />
          </label>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setEditInquiry(null)} className="rounded border border-border px-3 py-1.5 text-xs">Cancel</button>
            <button type="submit" disabled={isBusy} className="inline-flex items-center gap-1.5 rounded bg-[#006B5C] px-4 py-1.5 text-xs font-semibold text-white disabled:opacity-60">
              {busyKey === 'inq:edit' && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
              Save Inquiry
            </button>
          </div>
        </form>
      )}

      {confirmDeleteInquiry && (
        <ConfirmActionBar
          title={`Delete Inquiry: ${confirmDeleteInquiry.name}`}
          description={`Permanently remove the ${confirmDeleteInquiry.kind} inquiry from ${confirmDeleteInquiry.email}.`}
          busy={busyKey === `inq:del:${confirmDeleteInquiry.id}`}
          onConfirm={() => void confirmDeleteInquiryAction()}
          onCancel={() => setConfirmDeleteInquiry(null)}
        />
      )}

      <div className="overflow-x-auto rounded-xl border border-border bg-card" tabIndex={0} aria-label="Public inquiries table">
        <div className="border-b border-border px-4 py-3 text-sm font-bold">Contact &amp; Book Demo Inquiries ({inquiries.length})</div>
        <table className="w-full min-w-[700px] text-left text-xs">
          <thead className="border-b border-border bg-muted/40 uppercase text-muted-foreground">
            <tr><th className="px-4 py-2">Lead</th><th className="px-4 py-2">Type</th><th className="px-4 py-2">Status</th><th className="px-4 py-2">Created</th><th className="px-4 py-2">Actions</th></tr>
          </thead>
          <tbody className="divide-y divide-border/60">
            {inquiries.length === 0 ? <tr><td colSpan={5} className="px-4 py-4 text-muted-foreground">No public inquiries yet.</td></tr> : inquiries.map((q) => (
              <tr key={q.id}>
                <td className="px-4 py-2.5"><p className="font-semibold">{q.name}{q.company ? ` · ${q.company}` : ''}</p><p className="font-mono text-muted-foreground">{q.email}</p></td>
                <td className="px-4 py-2.5 font-mono">{q.kind}</td>
                <td className="px-4 py-2.5"><StatusPill status={q.status} /></td>
                <td className="px-4 py-2.5 text-muted-foreground">{formatDateTime(q.created_at)}</td>
                <td className="px-4 py-2.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <select disabled={isBusy} aria-label={`Status for ${q.name}`} value={q.status} onChange={(e) => void updateInquiryStatus(q, e.target.value)} className="rounded border border-border bg-background px-1.5 py-0.5 text-xs">
                      {['new', 'contacted', 'scheduled', 'closed', 'spam'].map((st) => <option key={st} value={st}>{st}</option>)}
                    </select>
                    <button
                      type="button"
                      disabled={isBusy}
                      aria-label={`Inspect or edit inquiry ${q.name}`}
                      onClick={() => {
                        setEditInquiry(q);
                        setEditInqName(q.name);
                        setEditInqCompany(q.company ?? '');
                        setEditInqMessage(q.message ?? '');
                        setEditInqStatus(q.status);
                      }}
                      className="inline-flex items-center gap-1 rounded border border-border px-2 py-0.5 hover:bg-muted"
                    >
                      <Pencil className="h-3 w-3" aria-hidden="true" />View/Edit
                    </button>
                    <button type="button" disabled={isBusy} aria-label={`Delete inquiry ${q.name}`} onClick={() => setConfirmDeleteInquiry(q)} className="rounded border border-border p-1 text-[#BA1A1A] hover:bg-muted"><Trash2 className="h-3 w-3" aria-hidden="true" /></button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

interface AuditRow { id: string; action: string; tenantName: string; actorEmail: string; target_type: string; target_id: string | null; metadata: Record<string, unknown>; created_at: string; }

export function AuditLogsPanel() {
  const [logs, setLogs] = useState<AuditRow[]>([]);
  const [filter, setFilter] = useState('');
  const [initialLoading, setInitialLoading] = useState(true);
  const { busyKey, isBusy, feedback, setFeedback, clearFeedback, runAction } = useAdminAction();

  const fetchLogs = useCallback(async (actionFilter = '') => {
    const res = await fetch(`/api/admin/audit-logs?action=${encodeURIComponent(actionFilter)}&limit=150`, { cache: 'no-store' });
    const body = await readApiJson<{ data?: AuditRow[]; error?: string }>(res, 'Could not load audit logs');
    setLogs(body.data ?? []);
    return (body.data ?? []).length;
  }, []);

  useEffect(() => {
    let cancelled = false;
    async function init() {
      try {
        const res = await fetch('/api/admin/audit-logs?limit=150', { cache: 'no-store' });
        const body = await readApiJson<{ data?: AuditRow[]; error?: string }>(res, 'Could not load audit logs');
        if (!cancelled) setLogs(body.data ?? []);
      } catch (err) {
        if (!cancelled) setFeedback({ tone: 'err', text: err instanceof Error ? err.message : 'Failed to load audit logs.' });
      } finally {
        if (!cancelled) setInitialLoading(false);
      }
    }
    void init();
    return () => { cancelled = true; };
  }, [setFeedback]);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 text-lg font-bold"><ScrollText className="h-5 w-5 text-[#006B5C]" aria-hidden="true" />Immutable Security &amp; Admin Audit Logs</h2>
          <p className="text-sm text-muted-foreground">Read-only security log — entries cannot be modified or deleted.</p>
        </div>
        <div className="flex gap-2">
          <input value={filter} onChange={(e) => { setFilter(e.target.value); void fetchLogs(e.target.value); }} placeholder="Filter action (e.g. backup)..." className="rounded-lg border border-border bg-card px-3 py-1.5 text-xs" />
          <button
            type="button"
            disabled={isBusy}
            onClick={() => void runAction('refresh', 'Loading audit logs...', () => fetchLogs(filter), (n) => `Loaded ${n} audit events.`)}
            className="inline-flex items-center gap-1 rounded-lg border border-border bg-card px-3 py-1.5 text-xs hover:bg-muted disabled:opacity-60"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${busyKey === 'refresh' ? 'animate-spin' : ''}`} aria-hidden="true" />
            Refresh
          </button>
        </div>
      </div>

      <AdminFeedbackBanner feedback={feedback} onDismiss={clearFeedback} />
      {initialLoading && <p className="text-sm text-muted-foreground">Loading audit logs...</p>}

      <div className="overflow-x-auto rounded-xl border border-border bg-card" tabIndex={0} aria-label="Audit logs table">
        <table className="w-full min-w-[780px] text-left text-xs">
          <thead className="border-b border-border bg-muted/40 uppercase text-muted-foreground">
            <tr><th className="px-4 py-2.5">Timestamp</th><th className="px-4 py-2.5">Action</th><th className="px-4 py-2.5">Actor</th><th className="px-4 py-2.5">Company / Scope</th><th className="px-4 py-2.5">Target / Metadata</th></tr>
          </thead>
          <tbody className="divide-y divide-border/60">
            {logs.length === 0 ? <tr><td colSpan={5} className="px-4 py-4 text-muted-foreground">No audit events match this filter.</td></tr> : logs.map((l) => (
              <tr key={l.id}>
                <td className="px-4 py-2.5 whitespace-nowrap text-muted-foreground">{formatDateTime(l.created_at)}</td>
                <td className="px-4 py-2.5 font-mono font-semibold text-foreground">{l.action}</td>
                <td className="px-4 py-2.5 font-mono">{l.actorEmail}</td>
                <td className="px-4 py-2.5">{l.tenantName}</td>
                <td className="px-4 py-2.5 font-mono text-muted-foreground">
                  <span>{l.target_type}{l.target_id ? `:${l.target_id.slice(0, 8)}` : ''}</span>
                  {l.metadata && Object.keys(l.metadata).length > 0 && (
                    <details className="mt-1">
                      <summary className="cursor-pointer text-[10px] font-semibold text-[#006B5C]">Metadata</summary>
                      <pre className="mt-1 max-w-xs overflow-x-auto rounded bg-muted p-1.5 text-[10px]">{JSON.stringify(l.metadata, null, 2)}</pre>
                    </details>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
