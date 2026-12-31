'use client';

import { useCallback, useEffect, useState } from 'react';
import { CreditCard, Flag, Plus, RefreshCw, Settings, Trash2 } from 'lucide-react';
import { StatusPill, type TenantRow } from './types';

interface PlanRow {
  id: string;
  code: string;
  name: string;
  description: string;
  monthly_price_minor: number | null;
  annual_price_minor: number | null;
  currency: string;
  is_custom_quote: boolean;
  is_public: boolean;
  is_active: boolean;
}

interface SubscriptionRow {
  id: string;
  tenantName: string;
  planName: string;
  status: string;
  billing_interval: string;
}

export function PlansPanel() {
  const [plans, setPlans] = useState<PlanRow[]>([]);
  const [subs, setSubs] = useState<SubscriptionRow[]>([]);
  const [tenants, setTenants] = useState<TenantRow[]>([]);
  const [feedback, setFeedback] = useState<string | null>(null);

  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [monthlyInr, setMonthlyInr] = useState('');
  const [annualInr, setAnnualInr] = useState('');

  const [subTenantId, setSubTenantId] = useState('');
  const [subPlanId, setSubPlanId] = useState('');
  const [subInterval, setSubInterval] = useState('monthly');

  const load = useCallback(async () => {
    const [pRes, tRes] = await Promise.all([
      fetch('/api/admin/plans', { cache: 'no-store' }),
      fetch('/api/admin/tenants', { cache: 'no-store' }),
    ]);
    if (pRes.ok) {
      const b = (await pRes.json()) as { data?: PlanRow[]; subscriptions?: SubscriptionRow[] };
      setPlans(b.data ?? []);
      setSubs(b.subscriptions ?? []);
    }
    if (tRes.ok) setTenants(((await tRes.json()) as { data?: TenantRow[] }).data ?? []);
  }, []);

  useEffect(() => {
    let cancelled = false;
    async function init() {
      const [pRes, tRes] = await Promise.all([
        fetch('/api/admin/plans', { cache: 'no-store' }),
        fetch('/api/admin/tenants', { cache: 'no-store' }),
      ]);
      if (cancelled) return;
      if (pRes.ok) {
        const b = (await pRes.json()) as { data?: PlanRow[]; subscriptions?: SubscriptionRow[] };
        setPlans(b.data ?? []);
        setSubs(b.subscriptions ?? []);
      }
      if (tRes.ok) setTenants(((await tRes.json()) as { data?: TenantRow[] }).data ?? []);
    }
    void init();
    return () => { cancelled = true; };
  }, []);

  async function savePlan(e: React.FormEvent) {
    e.preventDefault();
    setFeedback(null);
    const res = await fetch('/api/admin/plans', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        code,
        name,
        monthlyPriceMinor: monthlyInr ? Math.round(Number(monthlyInr) * 100) : null,
        annualPriceMinor: annualInr ? Math.round(Number(annualInr) * 100) : null,
        currency: 'INR',
      }),
    });
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    if (!res.ok) {
      setFeedback(body.error ?? 'Could not create plan.');
      return;
    }
    setCode(''); setName(''); setMonthlyInr(''); setAnnualInr('');
    setFeedback('Plan created.');
    await load();
  }

  async function togglePlanActive(p: PlanRow) {
    const res = await fetch(`/api/admin/plans/${p.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ isActive: !p.is_active }),
    });
    if (res.ok) { setFeedback(`Plan ${p.name} updated.`); await load(); }
  }

  async function assignSub(e: React.FormEvent) {
    e.preventDefault();
    const res = await fetch('/api/admin/subscriptions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ tenantId: subTenantId, planId: subPlanId, billingInterval: subInterval, status: 'active' }),
    });
    if (res.ok) { setFeedback('Subscription assigned.'); await load(); }
  }

  async function updateSubStatus(id: string, status: string) {
    const res = await fetch('/api/admin/subscriptions', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id, status }),
    });
    if (res.ok) { setFeedback(`Subscription marked ${status}.`); await load(); }
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <h2 className="flex items-center gap-2 text-lg font-bold"><CreditCard className="h-5 w-5 text-[#006B5C]" />Plans, Pricing &amp; Subscriptions</h2>
        <button type="button" onClick={() => void load()} className="inline-flex items-center gap-1 rounded-lg border border-border bg-card px-3 py-1.5 text-xs"><RefreshCw className="h-3.5 w-3.5" />Refresh</button>
      </div>
      {feedback && <div role="status" className="rounded-lg border border-border bg-muted/60 px-4 py-2 text-sm">{feedback}</div>}

      <div className="overflow-x-auto rounded-xl border border-border bg-card" tabIndex={0} aria-label="Plans catalog table">
        <table className="w-full text-left text-sm">
          <thead className="border-b border-border bg-muted/40 text-xs uppercase text-muted-foreground">
            <tr><th className="px-4 py-2.5">Plan</th><th className="px-4 py-2.5">Monthly</th><th className="px-4 py-2.5">Annual</th><th className="px-4 py-2.5">Status</th><th className="px-4 py-2.5">Action</th></tr>
          </thead>
          <tbody className="divide-y divide-border/60">
            {plans.map((p) => (
              <tr key={p.id}>
                <td className="px-4 py-2.5"><p className="font-semibold">{p.name}</p><p className="font-mono text-xs text-muted-foreground">{p.code}</p></td>
                <td className="px-4 py-2.5 font-mono text-xs">{p.is_custom_quote ? 'Custom quote' : p.monthly_price_minor === null ? 'Pending owner' : `${p.currency} ${(p.monthly_price_minor / 100).toFixed(2)}`}</td>
                <td className="px-4 py-2.5 font-mono text-xs">{p.is_custom_quote ? 'Custom quote' : p.annual_price_minor === null ? 'Pending owner' : `${p.currency} ${(p.annual_price_minor / 100).toFixed(2)}`}</td>
                <td className="px-4 py-2.5"><StatusPill status={p.is_active ? 'active' : 'disabled'} /></td>
                <td className="px-4 py-2.5">
                  <button type="button" onClick={() => void togglePlanActive(p)} className="rounded border border-border px-2 py-1 text-xs hover:bg-muted">
                    {p.is_active ? 'Deactivate' : 'Activate'}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <form onSubmit={(e) => void savePlan(e)} className="grid gap-3 rounded-xl border border-border bg-card p-5 sm:grid-cols-2">
          <h3 className="sm:col-span-2 flex items-center gap-1.5 text-sm font-bold"><Plus className="h-4 w-4 text-[#006B5C]" />Create New Plan</h3>
          <input required value={code} onChange={(e) => setCode(e.target.value.toLowerCase())} placeholder="code (e.g. pro-plus)" className="rounded-md border border-border bg-background px-3 py-2 font-mono text-sm" />
          <input required value={name} onChange={(e) => setName(e.target.value)} placeholder="Plan Name" className="rounded-md border border-border bg-background px-3 py-2 text-sm" />
          <input type="number" value={monthlyInr} onChange={(e) => setMonthlyInr(e.target.value)} placeholder="Monthly INR (blank=pending)" className="rounded-md border border-border bg-background px-3 py-2 text-sm" />
          <input type="number" value={annualInr} onChange={(e) => setAnnualInr(e.target.value)} placeholder="Annual INR (blank=pending)" className="rounded-md border border-border bg-background px-3 py-2 text-sm" />
          <button type="submit" className="sm:col-span-2 rounded-md bg-[#006B5C] px-4 py-2 text-sm font-semibold text-white">Create Plan</button>
        </form>

        <form onSubmit={(e) => void assignSub(e)} className="grid gap-3 rounded-xl border border-border bg-card p-5 sm:grid-cols-2">
          <h3 className="sm:col-span-2 flex items-center gap-1.5 text-sm font-bold"><Plus className="h-4 w-4 text-[#006B5C]" />Assign Company Subscription</h3>
          <select required value={subTenantId} onChange={(e) => setSubTenantId(e.target.value)} className="rounded-md border border-border bg-background px-3 py-2 text-sm">
            <option value="">Select company...</option>
            {tenants.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </select>
          <select required value={subPlanId} onChange={(e) => setSubPlanId(e.target.value)} className="rounded-md border border-border bg-background px-3 py-2 text-sm">
            <option value="">Select plan...</option>
            {plans.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
          <select value={subInterval} onChange={(e) => setSubInterval(e.target.value)} className="rounded-md border border-border bg-background px-3 py-2 text-sm">
            <option value="monthly">Monthly</option>
            <option value="quarterly">Quarterly</option>
            <option value="annual">Annual</option>
            <option value="custom">Custom</option>
          </select>
          <button type="submit" className="rounded-md bg-[#006B5C] px-4 py-2 text-sm font-semibold text-white">Assign</button>
        </form>
      </div>

      <div className="overflow-x-auto rounded-xl border border-border bg-card" tabIndex={0} aria-label="Company subscriptions table">
        <table className="w-full text-left text-sm">
          <thead className="border-b border-border bg-muted/40 text-xs uppercase text-muted-foreground">
            <tr><th className="px-4 py-2.5">Company</th><th className="px-4 py-2.5">Plan</th><th className="px-4 py-2.5">Interval</th><th className="px-4 py-2.5">Status</th><th className="px-4 py-2.5">Actions</th></tr>
          </thead>
          <tbody className="divide-y divide-border/60">
            {subs.length === 0 ? <tr><td colSpan={5} className="px-4 py-4 text-muted-foreground">No subscriptions assigned yet.</td></tr> : subs.map((s) => (
              <tr key={s.id}>
                <td className="px-4 py-2.5 font-medium">{s.tenantName}</td>
                <td className="px-4 py-2.5">{s.planName}</td>
                <td className="px-4 py-2.5 font-mono text-xs">{s.billing_interval}</td>
                <td className="px-4 py-2.5"><StatusPill status={s.status} /></td>
                <td className="px-4 py-2.5 flex gap-1.5">
                  <button type="button" onClick={() => void updateSubStatus(s.id, 'active')} className="rounded border border-border px-2 py-1 text-xs">Activate</button>
                  <button type="button" onClick={() => void updateSubStatus(s.id, 'suspended')} className="rounded border border-border px-2 py-1 text-xs">Suspend</button>
                  <button type="button" onClick={() => void updateSubStatus(s.id, 'cancelled')} className="rounded border border-border px-2 py-1 text-xs text-[#BA1A1A]">Cancel</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

interface FlagRow { key: string; description: string; default_enabled: boolean; environments: string[]; }
interface CmsRow { id: string; namespace: string; entry_key: string; locale: string; payload: Record<string, unknown>; is_published: boolean; }

export function FlagsCmsPanel() {
  const [flags, setFlags] = useState<FlagRow[]>([]);
  const [cms, setCms] = useState<CmsRow[]>([]);
  const [feedback, setFeedback] = useState<string | null>(null);

  const [flagKey, setFlagKey] = useState('');
  const [flagDesc, setFlagDesc] = useState('');
  const [flagEnabled, setFlagEnabled] = useState(true);

  const [cmsNs, setCmsNs] = useState('announcement');
  const [cmsKey, setCmsKey] = useState('');
  const [cmsJson, setCmsJson] = useState('{"title":"Notice","body":""}');
  const [cmsPub, setCmsPub] = useState(true);

  const load = useCallback(async () => {
    const [fRes, cRes] = await Promise.all([
      fetch('/api/admin/feature-flags', { cache: 'no-store' }),
      fetch('/api/admin/cms', { cache: 'no-store' }),
    ]);
    if (fRes.ok) setFlags(((await fRes.json()) as { data?: FlagRow[] }).data ?? []);
    if (cRes.ok) setCms(((await cRes.json()) as { data?: CmsRow[] }).data ?? []);
  }, []);

  useEffect(() => {
    let cancelled = false;
    async function init() {
      const [fRes, cRes] = await Promise.all([
        fetch('/api/admin/feature-flags', { cache: 'no-store' }),
        fetch('/api/admin/cms', { cache: 'no-store' }),
      ]);
      if (cancelled) return;
      if (fRes.ok) setFlags(((await fRes.json()) as { data?: FlagRow[] }).data ?? []);
      if (cRes.ok) setCms(((await cRes.json()) as { data?: CmsRow[] }).data ?? []);
    }
    void init();
    return () => { cancelled = true; };
  }, []);

  async function saveFlag(e: React.FormEvent) {
    e.preventDefault();
    const res = await fetch('/api/admin/feature-flags', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ key: flagKey, description: flagDesc, defaultEnabled: flagEnabled }),
    });
    if (res.ok) { setFlagKey(''); setFlagDesc(''); setFeedback('Feature flag saved.'); await load(); }
  }

  async function saveCms(e: React.FormEvent) {
    e.preventDefault();
    let payload: Record<string, unknown>;
    try { payload = JSON.parse(cmsJson) as Record<string, unknown>; } catch { setFeedback('Invalid CMS JSON.'); return; }
    const res = await fetch('/api/admin/cms', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ namespace: cmsNs, entryKey: cmsKey, payload, isPublished: cmsPub }),
    });
    if (res.ok) { setCmsKey(''); setFeedback('CMS entry saved.'); await load(); }
  }

  return (
    <div className="space-y-6">
      <h2 className="flex items-center gap-2 text-lg font-bold"><Flag className="h-5 w-5 text-[#006B5C]" />Feature Flags &amp; CMS Content</h2>
      {feedback && <div role="status" className="rounded-lg border border-border bg-muted/60 px-4 py-2 text-sm">{feedback}</div>}

      <div className="grid gap-6 lg:grid-cols-2">
        <div className="space-y-4 rounded-xl border border-border bg-card p-5">
          <h3 className="text-sm font-bold">Module Feature Flags ({flags.length})</h3>
          <form onSubmit={(e) => void saveFlag(e)} className="grid gap-2">
            <input required value={flagKey} onChange={(e) => setFlagKey(e.target.value)} placeholder="e.g. module.voice_calling" className="rounded-md border border-border bg-background px-3 py-1.5 font-mono text-xs" />
            <input value={flagDesc} onChange={(e) => setFlagDesc(e.target.value)} placeholder="Description" className="rounded-md border border-border bg-background px-3 py-1.5 text-xs" />
            <div className="flex items-center justify-between">
              <label className="inline-flex items-center gap-1.5 text-xs"><input type="checkbox" checked={flagEnabled} onChange={(e) => setFlagEnabled(e.target.checked)} />Enabled</label>
              <button type="submit" className="rounded-md bg-[#006B5C] px-3 py-1.5 text-xs font-semibold text-white">Save Flag</button>
            </div>
          </form>
          <ul className="divide-y divide-border text-xs">
            {flags.map((f) => (
              <li key={f.key} className="flex items-center justify-between py-2">
                <div><p className="font-mono font-semibold">{f.key}</p><p className="text-muted-foreground">{f.description}</p></div>
                <div className="flex items-center gap-1.5">
                  <StatusPill status={f.default_enabled ? 'enabled' : 'disabled'} />
                  <button type="button" onClick={() => void fetch(`/api/admin/feature-flags?key=${encodeURIComponent(f.key)}`, { method: 'DELETE' }).then(() => load())} className="rounded border border-border p-1 text-[#BA1A1A]"><Trash2 className="h-3 w-3" /></button>
                </div>
              </li>
            ))}
          </ul>
        </div>

        <div className="space-y-4 rounded-xl border border-border bg-card p-5">
          <h3 className="text-sm font-bold">CMS Entries / Service Catalog ({cms.length})</h3>
          <form onSubmit={(e) => void saveCms(e)} className="grid gap-2">
            <div className="grid grid-cols-2 gap-2">
              <select value={cmsNs} onChange={(e) => setCmsNs(e.target.value)} className="rounded-md border border-border bg-background px-2.5 py-1.5 text-xs">
                <option value="announcement">announcement</option>
                <option value="service_status">service_status</option>
                <option value="faq">faq</option>
                <option value="addon">addon</option>
                <option value="pricing">pricing</option>
              </select>
              <input required value={cmsKey} onChange={(e) => setCmsKey(e.target.value)} placeholder="entry key" className="rounded-md border border-border bg-background px-2.5 py-1.5 font-mono text-xs" />
            </div>
            <textarea rows={3} value={cmsJson} onChange={(e) => setCmsJson(e.target.value)} className="rounded-md border border-border bg-background p-2 font-mono text-xs" />
            <div className="flex items-center justify-between">
              <label className="inline-flex items-center gap-1.5 text-xs"><input type="checkbox" checked={cmsPub} onChange={(e) => setCmsPub(e.target.checked)} />Published</label>
              <button type="submit" className="rounded-md bg-[#006B5C] px-3 py-1.5 text-xs font-semibold text-white">Save CMS Entry</button>
            </div>
          </form>
          <ul className="divide-y divide-border text-xs">
            {cms.map((c) => (
              <li key={c.id} className="flex items-center justify-between py-2">
                <div><p className="font-mono font-semibold">{c.namespace}/{c.entry_key}</p></div>
                <div className="flex items-center gap-1.5">
                  <StatusPill status={c.is_published ? 'published' : 'draft'} />
                  <button type="button" onClick={() => void fetch(`/api/admin/cms?id=${encodeURIComponent(c.id)}`, { method: 'DELETE' }).then(() => load())} className="rounded border border-border p-1 text-[#BA1A1A]"><Trash2 className="h-3 w-3" /></button>
                </div>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </div>
  );
}

interface SettingRow { key: string; category: string; label: string; description: string; value_json: Record<string, unknown>; is_public: boolean; }

export function SettingsPanel() {
  const [settings, setSettings] = useState<SettingRow[]>([]);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [key, setKey] = useState('');
  const [category, setCategory] = useState('general');
  const [label, setLabel] = useState('');
  const [valueStr, setValueStr] = useState('{"value":""}');
  const [isPublic, setIsPublic] = useState(false);

  const load = useCallback(async () => {
    const res = await fetch('/api/admin/settings', { cache: 'no-store' });
    if (res.ok) setSettings(((await res.json()) as { data?: SettingRow[] }).data ?? []);
  }, []);

  useEffect(() => {
    let cancelled = false;
    async function init() {
      const res = await fetch('/api/admin/settings', { cache: 'no-store' });
      if (!cancelled && res.ok) setSettings(((await res.json()) as { data?: SettingRow[] }).data ?? []);
    }
    void init();
    return () => { cancelled = true; };
  }, []);

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    let valueJson: Record<string, unknown>;
    try { valueJson = JSON.parse(valueStr) as Record<string, unknown>; } catch { setFeedback('Value must be valid JSON.'); return; }
    const res = await fetch('/api/admin/settings', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ key, category, label, valueJson, isPublic }),
    });
    if (res.ok) { setFeedback(`Setting "${key}" saved.`); await load(); }
  }

  return (
    <div className="space-y-6">
      <h2 className="flex items-center gap-2 text-lg font-bold"><Settings className="h-5 w-5 text-[#006B5C]" />Platform Settings &amp; Configuration</h2>
      {feedback && <div role="status" className="rounded-lg border border-border bg-muted/60 px-4 py-2 text-sm">{feedback}</div>}

      <form onSubmit={(e) => void handleSave(e)} className="grid gap-3 rounded-xl border border-border bg-card p-5 sm:grid-cols-2 lg:grid-cols-4">
        <input required value={key} onChange={(e) => setKey(e.target.value)} placeholder="setting.key" className="rounded-md border border-border bg-background px-3 py-2 font-mono text-xs" />
        <input required value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Display Label" className="rounded-md border border-border bg-background px-3 py-2 text-xs" />
        <select value={category} onChange={(e) => setCategory(e.target.value)} className="rounded-md border border-border bg-background px-3 py-2 text-xs">
          {['general', 'brand', 'security', 'billing', 'backups', 'notifications', 'compliance'].map((c) => <option key={c} value={c}>{c}</option>)}
        </select>
        <input required value={valueStr} onChange={(e) => setValueStr(e.target.value)} placeholder='{"value": true}' className="rounded-md border border-border bg-background px-3 py-2 font-mono text-xs" />
        <div className="sm:col-span-2 lg:col-span-4 flex items-center justify-between">
          <label className="inline-flex items-center gap-1.5 text-xs"><input type="checkbox" checked={isPublic} onChange={(e) => setIsPublic(e.target.checked)} />Public readable</label>
          <button type="submit" className="rounded-md bg-[#006B5C] px-4 py-2 text-xs font-semibold text-white">Save / Update Setting</button>
        </div>
      </form>

      <div className="overflow-x-auto rounded-xl border border-border bg-card" tabIndex={0} aria-label="Platform settings table">
        <table className="w-full text-left text-sm">
          <thead className="border-b border-border bg-muted/40 text-xs uppercase text-muted-foreground">
            <tr><th className="px-4 py-2.5">Key</th><th className="px-4 py-2.5">Category</th><th className="px-4 py-2.5">Value</th><th className="px-4 py-2.5">Action</th></tr>
          </thead>
          <tbody className="divide-y divide-border/60">
            {settings.map((s) => (
              <tr key={s.key}>
                <td className="px-4 py-2.5"><p className="font-mono text-xs font-semibold">{s.key}</p><p className="text-[11px] text-muted-foreground">{s.label}</p></td>
                <td className="px-4 py-2.5 text-xs">{s.category}</td>
                <td className="px-4 py-2.5 font-mono text-xs text-muted-foreground">{JSON.stringify(s.value_json)}</td>
                <td className="px-4 py-2.5 flex gap-1.5">
                  <button type="button" onClick={() => { setKey(s.key); setCategory(s.category); setLabel(s.label); setValueStr(JSON.stringify(s.value_json)); setIsPublic(s.is_public); }} className="rounded border border-border px-2 py-1 text-xs">Edit</button>
                  <button type="button" onClick={() => void fetch(`/api/admin/settings?key=${encodeURIComponent(s.key)}`, { method: 'DELETE' }).then(() => load())} className="rounded border border-border px-2 py-1 text-xs text-[#BA1A1A]">Delete</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
