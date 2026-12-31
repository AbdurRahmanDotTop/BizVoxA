'use client';

import { useCallback, useEffect, useState } from 'react';
import { LifeBuoy, Plug, RefreshCw, ScrollText, Trash2 } from 'lucide-react';
import { StatusPill, formatDateTime, type TenantRow } from './types';

interface WaRow { id: string; tenantName: string; waba_id: string; phone_number_id: string; status: string; is_coexistence: boolean; }
interface PayRow { id: string; tenantName: string; provider: string; environment: string; display_label: string; is_active: boolean; }
interface ChRow { id: string; tenantName: string; channel: string; status: string; }

export function IntegrationsPanel() {
  const [wa, setWa] = useState<WaRow[]>([]);
  const [pay, setPay] = useState<PayRow[]>([]);
  const [ch, setCh] = useState<ChRow[]>([]);
  const [feedback, setFeedback] = useState<string | null>(null);

  const load = useCallback(async () => {
    const res = await fetch('/api/admin/integrations', { cache: 'no-store' });
    if (res.ok) {
      const b = (await res.json()) as { whatsapp?: WaRow[]; payments?: PayRow[]; channels?: ChRow[] };
      setWa(b.whatsapp ?? []);
      setPay(b.payments ?? []);
      setCh(b.channels ?? []);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    async function init() {
      const res = await fetch('/api/admin/integrations', { cache: 'no-store' });
      if (!cancelled && res.ok) {
        const b = (await res.json()) as { whatsapp?: WaRow[]; payments?: PayRow[]; channels?: ChRow[] };
        setWa(b.whatsapp ?? []);
        setPay(b.payments ?? []);
        setCh(b.channels ?? []);
      }
    }
    void init();
    return () => { cancelled = true; };
  }, []);

  async function toggle(kind: 'whatsapp' | 'payment' | 'channel', id: string, active: boolean) {
    const res = await fetch('/api/admin/integrations', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ kind, id, active }),
    });
    if (res.ok) { setFeedback(`${kind} connection updated.`); await load(); }
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="flex items-center gap-2 text-lg font-bold"><Plug className="h-5 w-5 text-[#006B5C]" />Connected Services &amp; Integrations</h2>
          <p className="text-sm text-muted-foreground">Metadata only — zero plaintext tokens or gateway secrets are ever exposed.</p>
        </div>
        <button type="button" onClick={() => void load()} className="inline-flex items-center gap-1 rounded-lg border border-border bg-card px-3 py-1.5 text-xs"><RefreshCw className="h-3.5 w-3.5" />Refresh</button>
      </div>
      {feedback && <div role="status" className="rounded-lg border border-border bg-muted/60 px-4 py-2 text-sm">{feedback}</div>}

      <div className="grid gap-6 lg:grid-cols-3">
        <div className="rounded-xl border border-border bg-card p-5">
          <h3 className="text-sm font-bold">WhatsApp Cloud API ({wa.length})</h3>
          <ul className="mt-3 divide-y divide-border text-xs">
            {wa.length === 0 ? <li className="py-3 text-muted-foreground">No WABA connections yet.</li> : wa.map((w) => (
              <li key={w.id} className="flex items-center justify-between py-2.5 gap-2">
                <div><p className="font-semibold">{w.tenantName}</p><p className="font-mono text-[11px] text-muted-foreground">{w.phone_number_id}</p></div>
                <button type="button" onClick={() => void toggle('whatsapp', w.id, w.status !== 'connected')} className="rounded border border-border px-2 py-1">{w.status === 'connected' ? 'Restrict' : 'Enable'}</button>
              </li>
            ))}
          </ul>
        </div>
        <div className="rounded-xl border border-border bg-card p-5">
          <h3 className="text-sm font-bold">Payment Gateways ({pay.length})</h3>
          <ul className="mt-3 divide-y divide-border text-xs">
            {pay.length === 0 ? <li className="py-3 text-muted-foreground">No gateway accounts connected yet.</li> : pay.map((p) => (
              <li key={p.id} className="flex items-center justify-between py-2.5 gap-2">
                <div><p className="font-semibold">{p.tenantName}</p><p className="font-mono text-[11px] text-muted-foreground">{p.provider} · {p.environment}</p></div>
                <button type="button" onClick={() => void toggle('payment', p.id, !p.is_active)} className="rounded border border-border px-2 py-1">{p.is_active ? 'Disable' : 'Enable'}</button>
              </li>
            ))}
          </ul>
        </div>
        <div className="rounded-xl border border-border bg-card p-5">
          <h3 className="text-sm font-bold">Other Channels ({ch.length})</h3>
          <ul className="mt-3 divide-y divide-border text-xs">
            {ch.length === 0 ? <li className="py-3 text-muted-foreground">No extra channels connected yet.</li> : ch.map((c) => (
              <li key={c.id} className="flex items-center justify-between py-2.5 gap-2">
                <div><p className="font-semibold">{c.tenantName}</p><p className="font-mono text-[11px] text-muted-foreground">{c.channel}</p></div>
                <button type="button" onClick={() => void toggle('channel', c.id, c.status !== 'connected')} className="rounded border border-border px-2 py-1">{c.status === 'connected' ? 'Disable' : 'Enable'}</button>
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
  const [tenantId, setTenantId] = useState('');
  const [reason, setReason] = useState('');
  const [duration, setDuration] = useState(30);
  const [feedback, setFeedback] = useState<string | null>(null);

  const load = useCallback(async () => {
    const [sRes, iRes, tRes] = await Promise.all([
      fetch('/api/admin/support-sessions', { cache: 'no-store' }),
      fetch('/api/admin/inquiries', { cache: 'no-store' }),
      fetch('/api/admin/tenants', { cache: 'no-store' }),
    ]);
    if (sRes.ok) setSessions(((await sRes.json()) as { data?: SessionRow[] }).data ?? []);
    if (iRes.ok) setInquiries(((await iRes.json()) as { data?: InquiryRow[] }).data ?? []);
    if (tRes.ok) setTenants(((await tRes.json()) as { data?: TenantRow[] }).data ?? []);
  }, []);

  useEffect(() => {
    let cancelled = false;
    async function init() {
      const [sRes, iRes, tRes] = await Promise.all([
        fetch('/api/admin/support-sessions', { cache: 'no-store' }),
        fetch('/api/admin/inquiries', { cache: 'no-store' }),
        fetch('/api/admin/tenants', { cache: 'no-store' }),
      ]);
      if (cancelled) return;
      if (sRes.ok) setSessions(((await sRes.json()) as { data?: SessionRow[] }).data ?? []);
      if (iRes.ok) setInquiries(((await iRes.json()) as { data?: InquiryRow[] }).data ?? []);
      if (tRes.ok) setTenants(((await tRes.json()) as { data?: TenantRow[] }).data ?? []);
    }
    void init();
    return () => { cancelled = true; };
  }, []);

  async function startSession(e: React.FormEvent) {
    e.preventDefault();
    const res = await fetch('/api/admin/support-sessions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ tenantId, reason, durationMinutes: Number(duration) }),
    });
    const b = (await res.json().catch(() => ({}))) as { error?: string };
    if (!res.ok) { setFeedback(b.error ?? 'Could not start support session.'); return; }
    setReason('');
    setFeedback('Time-boxed read-only support session logged.');
    await load();
  }

  return (
    <div className="space-y-6">
      <h2 className="flex items-center gap-2 text-lg font-bold"><LifeBuoy className="h-5 w-5 text-[#006B5C]" />Support Sessions &amp; Public Inquiries</h2>
      {feedback && <div role="status" className="rounded-lg border border-border bg-muted/60 px-4 py-2 text-sm">{feedback}</div>}

      <div className="rounded-xl border border-border bg-card p-5 space-y-4">
        <h3 className="text-sm font-bold">Time-Boxed Read-Only Support Sessions (max 60 mins)</h3>
        <form onSubmit={(e) => void startSession(e)} className="grid gap-3 md:grid-cols-4">
          <select required value={tenantId} onChange={(e) => setTenantId(e.target.value)} className="rounded-md border border-border bg-background px-3 py-2 text-xs">
            <option value="">Select company...</option>
            {tenants.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </select>
          <input required minLength={10} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Ticket / reason (min 10 chars)" className="rounded-md border border-border bg-background px-3 py-2 text-xs md:col-span-2" />
          <div className="flex gap-2">
            <input type="number" min={5} max={60} value={duration} onChange={(e) => setDuration(Number(e.target.value))} className="w-20 rounded-md border border-border bg-background px-2 py-2 text-xs" />
            <button type="submit" className="flex-1 rounded-md bg-[#006B5C] px-3 py-2 text-xs font-semibold text-white">Start RO</button>
          </div>
        </form>
        <ul className="divide-y divide-border text-xs">
          {sessions.length === 0 ? <li className="py-2 text-muted-foreground">No support sessions recorded.</li> : sessions.map((s) => (
            <li key={s.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
              <div><p className="font-semibold">{s.tenantName}</p><p className="text-muted-foreground">{s.reason} · expires {formatDateTime(s.expires_at)}</p></div>
              {s.ended_at ? <StatusPill status="closed" /> : (
                <button type="button" onClick={() => void fetch('/api/admin/support-sessions', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: s.id }) }).then(() => load())} className="rounded border border-border px-2 py-1 text-xs">End now</button>
              )}
            </li>
          ))}
        </ul>
      </div>

      <div className="overflow-x-auto rounded-xl border border-border bg-card" tabIndex={0} aria-label="Public inquiries table">
        <div className="border-b border-border px-4 py-3 text-sm font-bold">Contact &amp; Book Demo Inquiries ({inquiries.length})</div>
        <table className="w-full text-left text-xs">
          <thead className="border-b border-border bg-muted/40 uppercase text-muted-foreground">
            <tr><th className="px-4 py-2">Lead</th><th className="px-4 py-2">Type</th><th className="px-4 py-2">Status</th><th className="px-4 py-2">Created</th><th className="px-4 py-2">Actions</th></tr>
          </thead>
          <tbody className="divide-y divide-border/60">
            {inquiries.length === 0 ? <tr><td colSpan={5} className="px-4 py-4 text-muted-foreground">No public inquiries yet.</td></tr> : inquiries.map((q) => (
              <tr key={q.id}>
                <td className="px-4 py-2.5"><p className="font-semibold">{q.name}</p><p className="font-mono text-muted-foreground">{q.email}</p></td>
                <td className="px-4 py-2.5 font-mono">{q.kind}</td>
                <td className="px-4 py-2.5"><StatusPill status={q.status} /></td>
                <td className="px-4 py-2.5 text-muted-foreground">{formatDateTime(q.created_at)}</td>
                <td className="px-4 py-2.5 flex gap-1.5">
                  <select value={q.status} onChange={(e) => void fetch('/api/admin/inquiries', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: q.id, status: e.target.value }) }).then(() => load())} className="rounded border border-border bg-background px-1.5 py-0.5 text-xs">
                    {['new', 'contacted', 'scheduled', 'closed', 'spam'].map((st) => <option key={st} value={st}>{st}</option>)}
                  </select>
                  <button type="button" onClick={() => void fetch(`/api/admin/inquiries?id=${encodeURIComponent(q.id)}`, { method: 'DELETE' }).then(() => load())} className="rounded border border-border p-1 text-[#BA1A1A]"><Trash2 className="h-3 w-3" /></button>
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

  const load = useCallback(async (actionFilter = '') => {
    const res = await fetch(`/api/admin/audit-logs?action=${encodeURIComponent(actionFilter)}&limit=150`, { cache: 'no-store' });
    if (res.ok) setLogs(((await res.json()) as { data?: AuditRow[] }).data ?? []);
  }, []);

  useEffect(() => {
    let cancelled = false;
    async function init() {
      const res = await fetch('/api/admin/audit-logs?limit=150', { cache: 'no-store' });
      if (!cancelled && res.ok) setLogs(((await res.json()) as { data?: AuditRow[] }).data ?? []);
    }
    void init();
    return () => { cancelled = true; };
  }, []);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 text-lg font-bold"><ScrollText className="h-5 w-5 text-[#006B5C]" />Immutable Security &amp; Admin Audit Logs</h2>
          <p className="text-sm text-muted-foreground">Read-only record of every critical action, affected company/user, actor, and timestamp.</p>
        </div>
        <div className="flex gap-2">
          <input value={filter} onChange={(e) => { setFilter(e.target.value); void load(e.target.value); }} placeholder="Filter action (e.g. backup)..." className="rounded-lg border border-border bg-card px-3 py-1.5 text-xs" />
          <button type="button" onClick={() => void load(filter)} className="inline-flex items-center gap-1 rounded-lg border border-border bg-card px-3 py-1.5 text-xs"><RefreshCw className="h-3.5 w-3.5" />Refresh</button>
        </div>
      </div>

      <div className="overflow-x-auto rounded-xl border border-border bg-card" tabIndex={0} aria-label="Audit logs table">
        <table className="w-full text-left text-xs">
          <thead className="border-b border-border bg-muted/40 uppercase text-muted-foreground">
            <tr><th className="px-4 py-2.5">Timestamp</th><th className="px-4 py-2.5">Action</th><th className="px-4 py-2.5">Actor</th><th className="px-4 py-2.5">Company / Scope</th><th className="px-4 py-2.5">Target</th></tr>
          </thead>
          <tbody className="divide-y divide-border/60">
            {logs.length === 0 ? <tr><td colSpan={5} className="px-4 py-4 text-muted-foreground">No audit events match this filter.</td></tr> : logs.map((l) => (
              <tr key={l.id}>
                <td className="px-4 py-2.5 whitespace-nowrap text-muted-foreground">{formatDateTime(l.created_at)}</td>
                <td className="px-4 py-2.5 font-mono font-semibold text-foreground">{l.action}</td>
                <td className="px-4 py-2.5 font-mono">{l.actorEmail}</td>
                <td className="px-4 py-2.5">{l.tenantName}</td>
                <td className="px-4 py-2.5 font-mono text-muted-foreground">{l.target_type}{l.target_id ? `:${l.target_id.slice(0, 8)}` : ''}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
