'use client';

import { useCallback, useEffect, useState } from 'react';
import { CreditCard, Flag, Pencil, Plus, RefreshCw, Settings, Trash2 } from 'lucide-react';
import { useGlobalConfig } from '@/components/bizvoxa/global-config-provider';
import { CurrencySelector } from '@/components/bizvoxa/currency-selector';
import { fromMinorUnits, toMinorUnits } from '@/lib/currency/global';
import { StatusPill, type TenantRow } from './types';

interface PlanPriceRow {
  id: string;
  plan_id: string;
  currency_code: string;
  monthly_price_minor: number | null;
  annual_price_minor: number | null;
  is_active: boolean;
}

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
  const { currencies, defaultCurrency, formatMinor } = useGlobalConfig();
  const [plans, setPlans] = useState<PlanRow[]>([]);
  const [planPrices, setPlanPrices] = useState<PlanPriceRow[]>([]);
  const [subs, setSubs] = useState<SubscriptionRow[]>([]);
  const [tenants, setTenants] = useState<TenantRow[]>([]);
  const [feedback, setFeedback] = useState<string | null>(null);

  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [createCurrency, setCreateCurrency] = useState(defaultCurrency);
  const [monthlyInr, setMonthlyInr] = useState('');
  const [annualInr, setAnnualInr] = useState('');

  // Inline Edit Plan + per-currency price matrix state
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [editDesc, setEditDesc] = useState('');
  const [editMonthly, setEditMonthly] = useState('');
  const [editAnnual, setEditAnnual] = useState('');
  const [editCurrency, setEditCurrency] = useState(defaultCurrency);
  const [editCustomQuote, setEditCustomQuote] = useState(false);
  const [editPublic, setEditPublic] = useState(true);
  const [editActive, setEditActive] = useState(true);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const [subTenantId, setSubTenantId] = useState('');
  const [subPlanId, setSubPlanId] = useState('');
  const [subInterval, setSubInterval] = useState('monthly');

  const load = useCallback(async () => {
    const [pRes, ppRes, tRes] = await Promise.all([
      fetch('/api/admin/plans', { cache: 'no-store' }),
      fetch('/api/admin/plan-prices', { cache: 'no-store' }),
      fetch('/api/admin/tenants', { cache: 'no-store' }),
    ]);
    if (pRes.ok) {
      const b = (await pRes.json()) as { data?: PlanRow[]; subscriptions?: SubscriptionRow[] };
      setPlans(b.data ?? []);
      setSubs(b.subscriptions ?? []);
    }
    if (ppRes.ok) {
      setPlanPrices(((await ppRes.json()) as { data?: PlanPriceRow[] }).data ?? []);
    }
    if (tRes.ok) setTenants(((await tRes.json()) as { data?: TenantRow[] }).data ?? []);
  }, []);

  useEffect(() => {
    let cancelled = false;
    async function init() {
      const [pRes, ppRes, tRes] = await Promise.all([
        fetch('/api/admin/plans', { cache: 'no-store' }),
        fetch('/api/admin/plan-prices', { cache: 'no-store' }),
        fetch('/api/admin/tenants', { cache: 'no-store' }),
      ]);
      if (cancelled) return;
      if (pRes.ok) {
        const b = (await pRes.json()) as { data?: PlanRow[]; subscriptions?: SubscriptionRow[] };
        setPlans(b.data ?? []);
        setSubs(b.subscriptions ?? []);
      }
      if (ppRes.ok) {
        setPlanPrices(((await ppRes.json()) as { data?: PlanPriceRow[] }).data ?? []);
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
        monthlyPriceMinor: monthlyInr.trim() ? toMinorUnits(monthlyInr, createCurrency, currencies) : null,
        annualPriceMinor: annualInr.trim() ? toMinorUnits(annualInr, createCurrency, currencies) : null,
        currency: createCurrency,
      }),
    });
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    if (!res.ok) {
      setFeedback(body.error ?? 'Could not create plan.');
      return;
    }
    setCode(''); setName(''); setMonthlyInr(''); setAnnualInr('');
    setFeedback(`Plan created with ${createCurrency} currency.`);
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

  function loadCurrencyPricesIntoForm(plan: PlanRow, curCode: string) {
    const explicit = planPrices.find((pp) => pp.plan_id === plan.id && pp.currency_code === curCode);
    const monthlyMinor = explicit ? explicit.monthly_price_minor : (plan.currency === curCode ? plan.monthly_price_minor : null);
    const annualMinor = explicit ? explicit.annual_price_minor : (plan.currency === curCode ? plan.annual_price_minor : null);
    setEditCurrency(curCode);
    setEditMonthly(monthlyMinor === null ? '' : String(fromMinorUnits(monthlyMinor, curCode, currencies)));
    setEditAnnual(annualMinor === null ? '' : String(fromMinorUnits(annualMinor, curCode, currencies)));
  }

  function startEditPlan(p: PlanRow) {
    setEditingId(p.id);
    setEditName(p.name);
    setEditDesc(p.description ?? '');
    setEditCustomQuote(p.is_custom_quote);
    setEditPublic(p.is_public);
    setEditActive(p.is_active);
    loadCurrencyPricesIntoForm(p, defaultCurrency || p.currency);
  }

  async function saveEditedPlan(e: React.FormEvent) {
    e.preventDefault();
    if (!editingId) return;
    setFeedback(null);
    const mMinor = editMonthly.trim() === '' ? null : toMinorUnits(editMonthly, editCurrency, currencies);
    const aMinor = editAnnual.trim() === '' ? null : toMinorUnits(editAnnual, editCurrency, currencies);

    const [metaRes, priceRes] = await Promise.all([
      fetch(`/api/admin/plans/${editingId}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          name: editName,
          description: editDesc,
          isCustomQuote: editCustomQuote,
          isPublic: editPublic,
          isActive: editActive,
        }),
      }),
      fetch('/api/admin/plan-prices', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          planId: editingId,
          currencyCode: editCurrency,
          monthlyPriceMinor: mMinor,
          annualPriceMinor: aMinor,
          isActive: true,
        }),
      }),
    ]);

    if (!metaRes.ok || !priceRes.ok) {
      setFeedback('Could not update plan metadata or currency pricing.');
      return;
    }
    setEditingId(null);
    setFeedback(`Saved ${editCurrency} pricing for ${editName} — live on /pricing & / homepage!`);
    await load();
  }

  async function deletePlan(id: string) {
    setFeedback(null);
    const res = await fetch(`/api/admin/plans/${id}`, { method: 'DELETE' });
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    setConfirmDeleteId(null);
    if (!res.ok) { setFeedback(body.error ?? 'Could not delete plan.'); return; }
    setFeedback('Plan deleted.');
    await load();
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
                <td className="px-4 py-2.5 font-mono text-xs">{p.is_custom_quote ? 'Custom quote' : p.monthly_price_minor === null ? 'Pending owner' : formatMinor(p.monthly_price_minor, p.currency)}</td>
                <td className="px-4 py-2.5 font-mono text-xs">{p.is_custom_quote ? 'Custom quote' : p.annual_price_minor === null ? 'Pending owner' : formatMinor(p.annual_price_minor, p.currency)}</td>
                <td className="px-4 py-2.5"><StatusPill status={p.is_active ? 'active' : 'disabled'} /></td>
                <td className="px-4 py-2.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button type="button" onClick={() => startEditPlan(p)} className="inline-flex items-center gap-1 rounded border border-border px-2 py-1 text-xs hover:bg-muted">
                      <Pencil className="h-3 w-3" aria-hidden="true" />Edit
                    </button>
                    <button type="button" onClick={() => void togglePlanActive(p)} className="rounded border border-border px-2 py-1 text-xs hover:bg-muted">
                      {p.is_active ? 'Deactivate' : 'Activate'}
                    </button>
                    {confirmDeleteId === p.id ? (
                      <span className="inline-flex items-center gap-1">
                        <button type="button" onClick={() => void deletePlan(p.id)} className="rounded bg-[#BA1A1A] px-2 py-1 text-xs text-white">Confirm</button>
                        <button type="button" onClick={() => setConfirmDeleteId(null)} className="rounded border border-border px-2 py-1 text-xs">Cancel</button>
                      </span>
                    ) : (
                      <button type="button" aria-label={`Delete plan ${p.name}`} onClick={() => setConfirmDeleteId(p.id)} className="rounded border border-border p-1 text-[#BA1A1A] hover:bg-muted">
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    )}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {editingId && (
        <form onSubmit={(e) => void saveEditedPlan(e)} className="grid gap-3 rounded-xl border-2 border-[#006B5C]/40 bg-card p-5 sm:grid-cols-2 lg:grid-cols-3">
          <h3 className="sm:col-span-2 lg:col-span-3 text-sm font-bold text-[#006B5C]">
            Edit Platform Plan (updates /pricing &amp; / live!)
          </h3>
          <label className="text-xs font-medium">
            Plan Name
            <input required value={editName} onChange={(e) => setEditName(e.target.value)} className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm" />
          </label>
          <label className="text-xs font-medium">
            Monthly Price ({editCurrency}, blank = Pending owner)
            <input type="number" step="0.01" min={0} value={editMonthly} onChange={(e) => setEditMonthly(e.target.value)} className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 font-mono text-sm" />
          </label>
          <label className="text-xs font-medium">
            Annual Price ({editCurrency}, blank = Pending owner)
            <input type="number" step="0.01" min={0} value={editAnnual} onChange={(e) => setEditAnnual(e.target.value)} className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 font-mono text-sm" />
          </label>
          <label className="text-xs font-medium">
            Currency (Active Platform Currencies)
            <div className="mt-1">
              <CurrencySelector
                value={editCurrency}
                ariaLabel="Plan edit currency"
                onChange={(nextCur) => {
                  const planObj = plans.find((x) => x.id === editingId);
                  if (planObj) loadCurrencyPricesIntoForm(planObj, nextCur);
                  else setEditCurrency(nextCur);
                }}
                className="w-full rounded-md border border-border bg-background px-3 py-2 font-mono text-sm"
              />
            </div>
          </label>
          <label className="sm:col-span-2 text-xs font-medium">
            Description
            <input value={editDesc} onChange={(e) => setEditDesc(e.target.value)} className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm" />
          </label>
          <div className="sm:col-span-2 lg:col-span-3 flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap gap-4 text-xs">
              <label className="inline-flex items-center gap-1.5"><input type="checkbox" checked={editCustomQuote} onChange={(e) => setEditCustomQuote(e.target.checked)} />Custom quote</label>
              <label className="inline-flex items-center gap-1.5"><input type="checkbox" checked={editPublic} onChange={(e) => setEditPublic(e.target.checked)} />Show on /pricing</label>
              <label className="inline-flex items-center gap-1.5"><input type="checkbox" checked={editActive} onChange={(e) => setEditActive(e.target.checked)} />Active</label>
            </div>
            <div className="flex gap-2">
              <button type="button" onClick={() => setEditingId(null)} className="rounded-md border border-border px-4 py-2 text-xs font-semibold">Cancel</button>
              <button type="submit" className="rounded-md bg-[#006B5C] px-4 py-2 text-xs font-semibold text-white">Save Live Changes</button>
            </div>
          </div>
        </form>
      )}

      <div className="grid gap-6 lg:grid-cols-2">
        <form onSubmit={(e) => void savePlan(e)} className="grid gap-3 rounded-xl border border-border bg-card p-5 sm:grid-cols-2">
          <h3 className="sm:col-span-2 flex items-center gap-1.5 text-sm font-bold"><Plus className="h-4 w-4 text-[#006B5C]" />Create New Plan</h3>
          <input required value={code} onChange={(e) => setCode(e.target.value.toLowerCase())} placeholder="code (e.g. pro-plus)" className="rounded-md border border-border bg-background px-3 py-2 font-mono text-sm" />
          <input required value={name} onChange={(e) => setName(e.target.value)} placeholder="Plan Name" className="rounded-md border border-border bg-background px-3 py-2 text-sm" />
          <div className="sm:col-span-2">
            <CurrencySelector
              value={createCurrency}
              onChange={setCreateCurrency}
              ariaLabel="New plan currency"
              className="w-full rounded-md border border-border bg-background px-3 py-2 font-mono text-xs"
            />
          </div>
          <input type="number" step="0.01" value={monthlyInr} onChange={(e) => setMonthlyInr(e.target.value)} placeholder={`Monthly ${createCurrency} (blank=pending)`} className="rounded-md border border-border bg-background px-3 py-2 text-sm" />
          <input type="number" step="0.01" value={annualInr} onChange={(e) => setAnnualInr(e.target.value)} placeholder={`Annual ${createCurrency} (blank=pending)`} className="rounded-md border border-border bg-background px-3 py-2 text-sm" />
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
