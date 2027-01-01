'use client';

import { useCallback, useEffect, useState } from 'react';
import { LifeBuoy, Loader2, Plug, RefreshCw, ScrollText, Trash2 } from 'lucide-react';
import { AdminFeedbackBanner, ConfirmActionBar, readApiJson, useAdminAction } from './admin-ui';
import { SupportBookingManager } from './support-booking-manager';
import { StatusPill, formatDateTime, type TenantRow } from './types';

interface WaRow { id: string; tenantName: string; waba_id: string; phone_number_id: string; status: string; is_coexistence: boolean; }
interface PayRow { id: string; tenantName: string; provider: string; environment: string; display_label: string; is_active: boolean; health_status?: string; last_error?: string | null; }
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
                <div>
                  <p className="font-semibold">{p.tenantName} <span className="font-normal text-muted-foreground">· {p.display_label}</span></p>
                  <p className="font-mono text-[11px] text-muted-foreground">{p.provider} · {p.environment} · <StatusPill status={p.health_status ?? (p.is_active ? 'active' : 'inactive')} /></p>
                  {p.last_error && <p className="mt-0.5 max-w-xs text-[10px] text-[#BA1A1A]">{p.last_error}</p>}
                </div>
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

export function SupportInquiriesPanel() {
  const [sessions, setSessions] = useState<SessionRow[]>([]);
  const [tenants, setTenants] = useState<TenantRow[]>([]);
  const { busyKey, isBusy, feedback, setFeedback, clearFeedback, runAction } = useAdminAction();

  const [tenantId, setTenantId] = useState('');
  const [reason, setReason] = useState('');
  const [duration, setDuration] = useState(30);
  const [confirmDeleteSession, setConfirmDeleteSession] = useState<SessionRow | null>(null);

  const fetchSessions = useCallback(async () => {
    const [sRes, tRes] = await Promise.all([
      fetch('/api/admin/support-sessions', { cache: 'no-store' }),
      fetch('/api/admin/tenants', { cache: 'no-store' }),
    ]);
    const sBody = await readApiJson<{ data?: SessionRow[]; error?: string }>(sRes, 'Could not load support sessions');
    const tBody = await readApiJson<{ data?: TenantRow[]; error?: string }>(tRes, 'Could not load companies');
    setSessions(sBody.data ?? []);
    setTenants(tBody.data ?? []);
  }, []);

  useEffect(() => {
    let cancelled = false;
    async function init() {
      try {
        const [sRes, tRes] = await Promise.all([
          fetch('/api/admin/support-sessions', { cache: 'no-store' }),
          fetch('/api/admin/tenants', { cache: 'no-store' }),
        ]);
        if (cancelled) return;
        const sBody = await readApiJson<{ data?: SessionRow[]; error?: string }>(sRes, 'Could not load support sessions');
        const tBody = await readApiJson<{ data?: TenantRow[]; error?: string }>(tRes, 'Could not load companies');
        if (!cancelled) {
          setSessions(sBody.data ?? []);
          setTenants(tBody.data ?? []);
        }
      } catch (err) {
        if (!cancelled) setFeedback({ tone: 'err', text: err instanceof Error ? err.message : 'Failed to load support sessions.' });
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
        await fetchSessions();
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
        await fetchSessions();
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
        await fetchSessions();
        return true;
      },
      'Support session deleted.'
    );
    if (ok) setConfirmDeleteSession(null);
  }

  const sessionsPanel = (
    <div className="space-y-4">
      <AdminFeedbackBanner feedback={feedback} onDismiss={clearFeedback} />
      <div className="space-y-4 rounded-xl border border-border bg-card p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="flex items-center gap-2 text-sm font-bold">
            <LifeBuoy className="h-4 w-4 text-[#006B5C]" aria-hidden="true" />
            Time-Boxed Read-Only Support Sessions (max 60 mins)
          </h3>
        </div>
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
    </div>
  );

  return (
    <SupportBookingManager
      sessionsPanel={sessionsPanel}
      onSessionsRefresh={fetchSessions}
    />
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
