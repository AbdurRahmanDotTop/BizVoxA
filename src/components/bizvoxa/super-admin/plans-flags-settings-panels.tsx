'use client';

import { useCallback, useEffect, useState } from 'react';
import { CreditCard, Flag, Loader2, Pencil, Plus, RefreshCw, Settings, Trash2, X } from 'lucide-react';
import { useGlobalConfig } from '@/components/bizvoxa/global-config-provider';
import { CurrencySelector } from '@/components/bizvoxa/currency-selector';
import { fromMinorUnits, toMinorUnits } from '@/lib/currency/global';
import { AdminFeedbackBanner, AdminModal, ConfirmActionBar, readApiJson, useAdminAction } from './admin-ui';
import { PricingPageCmsManager } from './pricing-page-cms-manager';
import { MetaWhatsAppPricingPanel } from './meta-whatsapp-pricing-panel';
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
  sort_order?: number;
}

interface SubscriptionRow {
  id: string;
  plan_id?: string;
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
  const [initialLoading, setInitialLoading] = useState(true);
  const { busyKey, isBusy, feedback, setFeedback, clearFeedback, runAction } = useAdminAction();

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
  const [editSortOrder, setEditSortOrder] = useState('1');
  const [confirmDeletePlan, setConfirmDeletePlan] = useState<PlanRow | null>(null);

  // Assign subscription
  const [subTenantId, setSubTenantId] = useState('');
  const [subPlanId, setSubPlanId] = useState('');
  const [subInterval, setSubInterval] = useState('monthly');

  // Edit / delete subscription
  const [editSub, setEditSub] = useState<SubscriptionRow | null>(null);
  const [editSubPlanId, setEditSubPlanId] = useState('');
  const [editSubInterval, setEditSubInterval] = useState('monthly');
  const [editSubStatus, setEditSubStatus] = useState('active');
  const [confirmDeleteSub, setConfirmDeleteSub] = useState<SubscriptionRow | null>(null);

  const fetchAll = useCallback(async () => {
    const [pRes, ppRes, tRes] = await Promise.all([
      fetch('/api/admin/plans', { cache: 'no-store' }),
      fetch('/api/admin/plan-prices', { cache: 'no-store' }),
      fetch('/api/admin/tenants', { cache: 'no-store' }),
    ]);
    const pBody = await readApiJson<{ data?: PlanRow[]; subscriptions?: SubscriptionRow[]; error?: string }>(pRes, 'Could not load plans');
    const ppBody = await readApiJson<{ data?: PlanPriceRow[]; error?: string }>(ppRes, 'Could not load currency prices');
    const tBody = await readApiJson<{ data?: TenantRow[]; error?: string }>(tRes, 'Could not load companies');
    setPlans(pBody.data ?? []);
    setSubs(pBody.subscriptions ?? []);
    setPlanPrices(ppBody.data ?? []);
    setTenants(tBody.data ?? []);
    return (pBody.data ?? []).length;
  }, []);

  const load = useCallback(async () => {
    await runAction('refresh', 'Loading plans and subscriptions...', fetchAll, (n) => `Loaded ${n} subscription plans.`);
  }, [fetchAll, runAction]);

  useEffect(() => {
    let cancelled = false;
    async function init() {
      try {
        const [pRes, ppRes, tRes] = await Promise.all([
          fetch('/api/admin/plans', { cache: 'no-store' }),
          fetch('/api/admin/plan-prices', { cache: 'no-store' }),
          fetch('/api/admin/tenants', { cache: 'no-store' }),
        ]);
        if (cancelled) return;
        const pBody = await readApiJson<{ data?: PlanRow[]; subscriptions?: SubscriptionRow[]; error?: string }>(pRes, 'Could not load plans');
        const ppBody = await readApiJson<{ data?: PlanPriceRow[]; error?: string }>(ppRes, 'Could not load currency prices');
        const tBody = await readApiJson<{ data?: TenantRow[]; error?: string }>(tRes, 'Could not load companies');
        if (!cancelled) {
          setPlans(pBody.data ?? []);
          setSubs(pBody.subscriptions ?? []);
          setPlanPrices(ppBody.data ?? []);
          setTenants(tBody.data ?? []);
        }
      } catch (err) {
        if (!cancelled) setFeedback({ tone: 'err', text: err instanceof Error ? err.message : 'Failed to load plans.' });
      } finally {
        if (!cancelled) setInitialLoading(false);
      }
    }
    void init();
    return () => { cancelled = true; };
  }, [setFeedback]);

  async function savePlan(e: React.FormEvent) {
    e.preventDefault();
    const ok = await runAction(
      'plan:create',
      `Creating plan "${name}"...`,
      async () => {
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
        await readApiJson(res, 'Could not create plan');
        await fetchAll();
        return true;
      },
      `Plan "${name}" created with ${createCurrency} currency.`
    );
    if (ok) {
      setCode('');
      setName('');
      setMonthlyInr('');
      setAnnualInr('');
    }
  }

  async function togglePlanActive(p: PlanRow) {
    await runAction(
      `plan:toggle:${p.id}`,
      `${p.is_active ? 'Deactivating' : 'Activating'} plan "${p.name}"...`,
      async () => {
        const res = await fetch(`/api/admin/plans/${p.id}`, {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ isActive: !p.is_active }),
        });
        await readApiJson(res, 'Could not update plan status');
        await fetchAll();
      },
      `Plan "${p.name}" ${p.is_active ? 'deactivated' : 'activated'}.`
    );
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
    setEditSortOrder(String(p.sort_order ?? 10));
    loadCurrencyPricesIntoForm(p, defaultCurrency || p.currency);
  }

  async function saveEditedPlan(e: React.FormEvent) {
    e.preventDefault();
    if (!editingId) return;
    const mMinor = editMonthly.trim() === '' ? null : toMinorUnits(editMonthly, editCurrency, currencies);
    const aMinor = editAnnual.trim() === '' ? null : toMinorUnits(editAnnual, editCurrency, currencies);
    const ok = await runAction(
      'plan:edit',
      `Saving ${editCurrency} pricing for "${editName}"...`,
      async () => {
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
              sortOrder: Math.max(0, Number(editSortOrder) || 0),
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
        await readApiJson(metaRes, 'Could not update plan metadata');
        await readApiJson(priceRes, 'Could not update plan currency pricing');
        await fetchAll();
        return true;
      },
      `Saved ${editCurrency} pricing for "${editName}" — live on /pricing & /!`
    );
    if (ok) setEditingId(null);
  }

  async function confirmDeletePlanAction() {
    if (!confirmDeletePlan) return;
    const target = confirmDeletePlan;
    const ok = await runAction(
      `plan:delete:${target.id}`,
      `Deleting plan "${target.name}"...`,
      async () => {
        const res = await fetch(`/api/admin/plans/${target.id}`, { method: 'DELETE' });
        await readApiJson(res, 'Could not delete plan');
        await fetchAll();
        return true;
      },
      `Plan "${target.name}" deleted cleanly.`
    );
    if (ok) setConfirmDeletePlan(null);
  }

  async function assignSub(e: React.FormEvent) {
    e.preventDefault();
    const ok = await runAction(
      'sub:create',
      'Assigning subscription to company...',
      async () => {
        const res = await fetch('/api/admin/subscriptions', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ tenantId: subTenantId, planId: subPlanId, billingInterval: subInterval, status: 'active' }),
        });
        await readApiJson(res, 'Could not assign subscription');
        await fetchAll();
        return true;
      },
      'Subscription assigned successfully.'
    );
    if (ok) {
      setSubTenantId('');
      setSubPlanId('');
    }
  }

  async function updateSubStatus(id: string, status: string) {
    await runAction(
      `sub:status:${id}`,
      `Updating subscription status to ${status}...`,
      async () => {
        const res = await fetch('/api/admin/subscriptions', {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ id, status }),
        });
        await readApiJson(res, 'Could not update subscription status');
        await fetchAll();
      },
      `Subscription marked ${status}.`
    );
  }

  async function saveEditedSub(e: React.FormEvent) {
    e.preventDefault();
    if (!editSub) return;
    const ok = await runAction(
      'sub:edit',
      `Updating subscription for ${editSub.tenantName}...`,
      async () => {
        const res = await fetch('/api/admin/subscriptions', {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            id: editSub.id,
            planId: editSubPlanId || undefined,
            billingInterval: editSubInterval,
            status: editSubStatus,
          }),
        });
        await readApiJson(res, 'Could not update subscription');
        await fetchAll();
        return true;
      },
      `Subscription for ${editSub.tenantName} updated.`
    );
    if (ok) setEditSub(null);
  }

  async function confirmDeleteSubAction() {
    if (!confirmDeleteSub) return;
    const target = confirmDeleteSub;
    const ok = await runAction(
      `sub:delete:${target.id}`,
      `Deleting subscription for ${target.tenantName}...`,
      async () => {
        const res = await fetch(`/api/admin/subscriptions?id=${encodeURIComponent(target.id)}`, { method: 'DELETE' });
        await readApiJson(res, 'Could not delete subscription');
        await fetchAll();
        return true;
      },
      `Subscription for ${target.tenantName} deleted.`
    );
    if (ok) setConfirmDeleteSub(null);
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 text-lg font-bold">
          <CreditCard className="h-5 w-5 text-[#006B5C]" aria-hidden="true" />
          Plans, Pricing &amp; Subscriptions (Full CRUD)
        </h2>
        <button
          type="button"
          disabled={isBusy}
          onClick={() => void load()}
          className="inline-flex items-center gap-1 rounded-lg border border-border bg-card px-3 py-1.5 text-xs hover:bg-muted disabled:opacity-60"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${busyKey === 'refresh' ? 'animate-spin' : ''}`} aria-hidden="true" />
          {busyKey === 'refresh' ? 'Refreshing...' : 'Refresh'}
        </button>
      </div>

      <AdminFeedbackBanner feedback={feedback} onDismiss={clearFeedback} />

      {initialLoading && (
        <div className="flex items-center gap-2 rounded-xl border border-border bg-card p-5 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin text-[#006B5C]" aria-hidden="true" />
          Loading plans &amp; subscriptions...
        </div>
      )}

      <div className="overflow-x-auto rounded-xl border border-border bg-card" tabIndex={0} aria-label="Plans catalog table">
        <table className="w-full text-left text-sm">
          <thead className="border-b border-border bg-muted/40 text-xs uppercase text-muted-foreground">
            <tr><th className="px-4 py-2.5">Order</th><th className="px-4 py-2.5">Plan</th><th className="px-4 py-2.5">Monthly</th><th className="px-4 py-2.5">Annual</th><th className="px-4 py-2.5">Status</th><th className="px-4 py-2.5">Action</th></tr>
          </thead>
          <tbody className="divide-y divide-border/60">
            {plans.map((p) => (
              <tr key={p.id}>
                <td className="px-4 py-2.5 font-mono text-xs text-muted-foreground">{p.sort_order ?? '—'}</td>
                <td className="px-4 py-2.5"><p className="font-semibold">{p.name}</p><p className="font-mono text-xs text-muted-foreground">{p.code}</p></td>
                <td className="px-4 py-2.5 font-mono text-xs">{p.is_custom_quote ? 'Custom quote' : p.monthly_price_minor === null ? 'Pending owner' : formatMinor(p.monthly_price_minor, p.currency)}</td>
                <td className="px-4 py-2.5 font-mono text-xs">{p.is_custom_quote ? 'Custom quote' : p.annual_price_minor === null ? 'Pending owner' : formatMinor(p.annual_price_minor, p.currency)}</td>
                <td className="px-4 py-2.5"><StatusPill status={p.is_active ? 'active' : 'disabled'} /></td>
                <td className="px-4 py-2.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button type="button" disabled={isBusy} onClick={() => startEditPlan(p)} className="inline-flex items-center gap-1 rounded border border-border px-2 py-1 text-xs hover:bg-muted disabled:opacity-60">
                      <Pencil className="h-3 w-3" aria-hidden="true" />Edit
                    </button>
                    <button type="button" disabled={isBusy} onClick={() => void togglePlanActive(p)} className="rounded border border-border px-2 py-1 text-xs hover:bg-muted disabled:opacity-60">
                      {busyKey === `plan:toggle:${p.id}` ? 'Updating...' : p.is_active ? 'Deactivate' : 'Activate'}
                    </button>
                    <button type="button" disabled={isBusy} aria-label={`Delete plan ${p.name}`} onClick={() => setConfirmDeletePlan(p)} className="rounded border border-border p-1 text-[#BA1A1A] hover:bg-muted disabled:opacity-60">
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {confirmDeletePlan && (
        <ConfirmActionBar
          title={`Delete Plan: ${confirmDeletePlan.name}`}
          description="Ensure no active customer subscriptions rely on this plan before deleting."
          confirmLabel="Delete Plan"
          busy={busyKey === `plan:delete:${confirmDeletePlan.id}`}
          onConfirm={() => void confirmDeletePlanAction()}
          onCancel={() => setConfirmDeletePlan(null)}
        />
      )}

      <AdminModal
        open={Boolean(editingId)}
        onClose={() => setEditingId(null)}
        title={`Edit Platform Plan: ${editName}`}
        subtitle="Updates pricing, plan hierarchy order, visibility, and active status live on /pricing."
        size="lg"
        busy={busyKey === 'plan:edit'}
      >
        <form onSubmit={(e) => void saveEditedPlan(e)} className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <label className="text-xs font-medium">
            Plan Name
            <input required value={editName} onChange={(e) => setEditName(e.target.value)} className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm" />
          </label>
          <label className="text-xs font-medium">
            Display Order (Hierarchy)
            <input type="number" min={0} max={999} value={editSortOrder} onChange={(e) => setEditSortOrder(e.target.value)} className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 font-mono text-sm" />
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
          <label className="text-xs font-medium">
            Monthly Price ({editCurrency}, blank = Pending owner)
            <input type="number" step="0.01" min={0} value={editMonthly} onChange={(e) => setEditMonthly(e.target.value)} className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 font-mono text-sm" />
          </label>
          <label className="text-xs font-medium">
            Annual Price ({editCurrency}, blank = Pending owner)
            <input type="number" step="0.01" min={0} value={editAnnual} onChange={(e) => setEditAnnual(e.target.value)} className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 font-mono text-sm" />
          </label>
          <label className="sm:col-span-2 lg:col-span-3 text-xs font-medium">
            Description
            <input value={editDesc} onChange={(e) => setEditDesc(e.target.value)} className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm" />
          </label>
          <div className="sm:col-span-2 lg:col-span-3 flex flex-wrap items-center justify-between gap-3 pt-2">
            <div className="flex flex-wrap gap-4 text-xs">
              <label className="inline-flex items-center gap-1.5"><input type="checkbox" checked={editCustomQuote} onChange={(e) => setEditCustomQuote(e.target.checked)} />Custom quote</label>
              <label className="inline-flex items-center gap-1.5"><input type="checkbox" checked={editPublic} onChange={(e) => setEditPublic(e.target.checked)} />Show on /pricing</label>
              <label className="inline-flex items-center gap-1.5"><input type="checkbox" checked={editActive} onChange={(e) => setEditActive(e.target.checked)} />Active</label>
            </div>
            <div className="flex gap-2">
              <button type="button" onClick={() => setEditingId(null)} className="rounded-md border border-border px-4 py-2 text-xs font-semibold">Cancel</button>
              <button type="submit" disabled={isBusy} className="inline-flex items-center gap-1.5 rounded-md bg-[#006B5C] px-4 py-2 text-xs font-semibold text-white disabled:opacity-60">
                {busyKey === 'plan:edit' && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
                {busyKey === 'plan:edit' ? 'Saving...' : 'Save Live Changes'}
              </button>
            </div>
          </div>
        </form>
      </AdminModal>

      <div className="grid gap-6 lg:grid-cols-2">
        <form onSubmit={(e) => void savePlan(e)} className="grid gap-3 rounded-xl border border-border bg-card p-5 sm:grid-cols-2">
          <h3 className="sm:col-span-2 flex items-center gap-1.5 text-sm font-bold"><Plus className="h-4 w-4 text-[#006B5C]" aria-hidden="true" />Create New Plan</h3>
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
          <button type="submit" disabled={isBusy} className="sm:col-span-2 inline-flex items-center justify-center gap-1.5 rounded-md bg-[#006B5C] px-4 py-2 text-sm font-semibold text-white disabled:opacity-60">
            {busyKey === 'plan:create' && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
            {busyKey === 'plan:create' ? 'Creating Plan...' : 'Create Plan'}
          </button>
        </form>

        <form onSubmit={(e) => void assignSub(e)} className="grid gap-3 rounded-xl border border-border bg-card p-5 sm:grid-cols-2">
          <h3 className="sm:col-span-2 flex items-center gap-1.5 text-sm font-bold"><Plus className="h-4 w-4 text-[#006B5C]" aria-hidden="true" />Assign Company Subscription</h3>
          <select aria-label="Select company for subscription" required value={subTenantId} onChange={(e) => setSubTenantId(e.target.value)} className="rounded-md border border-border bg-background px-3 py-2 text-sm">
            <option value="">Select company...</option>
            {tenants.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </select>
          <select aria-label="Select subscription plan" required value={subPlanId} onChange={(e) => setSubPlanId(e.target.value)} className="rounded-md border border-border bg-background px-3 py-2 text-sm">
            <option value="">Select plan...</option>
            {plans.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
          <select aria-label="Subscription billing interval" value={subInterval} onChange={(e) => setSubInterval(e.target.value)} className="rounded-md border border-border bg-background px-3 py-2 text-sm">
            <option value="monthly">Monthly</option>
            <option value="quarterly">Quarterly</option>
            <option value="annual">Annual</option>
            <option value="custom">Custom</option>
          </select>
          <button type="submit" disabled={isBusy} className="inline-flex items-center justify-center gap-1.5 rounded-md bg-[#006B5C] px-4 py-2 text-sm font-semibold text-white disabled:opacity-60">
            {busyKey === 'sub:create' && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
            {busyKey === 'sub:create' ? 'Assigning...' : 'Assign'}
          </button>
        </form>
      </div>

      {editSub && (
        <form onSubmit={(e) => void saveEditedSub(e)} className="grid gap-3 rounded-xl border border-[#006B5C]/40 bg-card p-5 sm:grid-cols-4">
          <div className="sm:col-span-4 flex items-center justify-between">
            <h3 className="text-sm font-bold text-[#006B5C]">Edit Subscription: {editSub.tenantName}</h3>
            <button type="button" onClick={() => setEditSub(null)} aria-label="Close edit subscription" className="rounded p-1 hover:bg-muted"><X className="h-4 w-4" /></button>
          </div>
          <select aria-label="Edit subscription plan" value={editSubPlanId} onChange={(e) => setEditSubPlanId(e.target.value)} className="rounded-md border border-border bg-background px-3 py-2 text-xs">
            <option value="">Keep current ({editSub.planName})</option>
            {plans.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
          <select aria-label="Edit subscription interval" value={editSubInterval} onChange={(e) => setEditSubInterval(e.target.value)} className="rounded-md border border-border bg-background px-3 py-2 text-xs">
            <option value="monthly">Monthly</option>
            <option value="quarterly">Quarterly</option>
            <option value="annual">Annual</option>
            <option value="custom">Custom</option>
          </select>
          <select aria-label="Edit subscription status" value={editSubStatus} onChange={(e) => setEditSubStatus(e.target.value)} className="rounded-md border border-border bg-background px-3 py-2 text-xs">
            {['trialing', 'active', 'past_due', 'suspended', 'cancelled'].map((st) => <option key={st} value={st}>{st}</option>)}
          </select>
          <button type="submit" disabled={isBusy} className="inline-flex items-center justify-center gap-1.5 rounded-md bg-[#006B5C] px-4 py-2 text-xs font-semibold text-white disabled:opacity-60">
            {busyKey === 'sub:edit' && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
            {busyKey === 'sub:edit' ? 'Saving...' : 'Save Subscription'}
          </button>
        </form>
      )}

      {confirmDeleteSub && (
        <ConfirmActionBar
          title={`Delete Subscription: ${confirmDeleteSub.tenantName}`}
          description={`Remove the ${confirmDeleteSub.planName} (${confirmDeleteSub.billing_interval}) subscription record from ${confirmDeleteSub.tenantName}.`}
          confirmLabel="Delete Subscription"
          busy={busyKey === `sub:delete:${confirmDeleteSub.id}`}
          onConfirm={() => void confirmDeleteSubAction()}
          onCancel={() => setConfirmDeleteSub(null)}
        />
      )}

      <div className="overflow-x-auto rounded-xl border border-border bg-card" tabIndex={0} aria-label="Company subscriptions table">
        <table className="w-full min-w-[720px] text-left text-sm">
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
                <td className="px-4 py-2.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => {
                        setEditSub(s);
                        setEditSubPlanId(s.plan_id ?? plans.find((pl) => pl.name === s.planName)?.id ?? '');
                        setEditSubInterval(s.billing_interval);
                        setEditSubStatus(s.status);
                      }}
                      className="inline-flex items-center gap-1 rounded border border-border px-2 py-1 text-xs hover:bg-muted"
                    >
                      <Pencil className="h-3 w-3" aria-hidden="true" />Edit
                    </button>
                    <button type="button" disabled={isBusy} onClick={() => void updateSubStatus(s.id, 'active')} className="rounded border border-border px-2 py-1 text-xs hover:bg-muted">Activate</button>
                    <button type="button" disabled={isBusy} onClick={() => void updateSubStatus(s.id, 'suspended')} className="rounded border border-border px-2 py-1 text-xs hover:bg-muted">Suspend</button>
                    <button type="button" disabled={isBusy} onClick={() => void updateSubStatus(s.id, 'cancelled')} className="rounded border border-border px-2 py-1 text-xs text-[#BA1A1A] hover:bg-muted">Cancel</button>
                    <button type="button" disabled={isBusy} aria-label={`Delete subscription for ${s.tenantName}`} onClick={() => setConfirmDeleteSub(s)} className="rounded border border-border p-1 text-[#BA1A1A] hover:bg-muted">
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <MetaWhatsAppPricingPanel />

      <PricingPageCmsManager plans={plans} />
    </div>
  );
}

interface FlagRow { key: string; description: string; default_enabled: boolean; environments: string[]; }
interface CmsRow { id: string; namespace: string; entry_key: string; locale: string; payload: Record<string, unknown>; is_published: boolean; }

export function FlagsCmsPanel() {
  const [flags, setFlags] = useState<FlagRow[]>([]);
  const [cms, setCms] = useState<CmsRow[]>([]);
  const [initialLoading, setInitialLoading] = useState(true);
  const { busyKey, isBusy, feedback, setFeedback, clearFeedback, runAction } = useAdminAction();

  const [flagKey, setFlagKey] = useState('');
  const [flagDesc, setFlagDesc] = useState('');
  const [flagEnabled, setFlagEnabled] = useState(true);
  const [editingFlagKey, setEditingFlagKey] = useState<string | null>(null);
  const [confirmDeleteFlag, setConfirmDeleteFlag] = useState<FlagRow | null>(null);

  const [cmsNs, setCmsNs] = useState('announcement');
  const [cmsKey, setCmsKey] = useState('');
  const [cmsJson, setCmsJson] = useState('{"title":"Notice","body":""}');
  const [cmsPub, setCmsPub] = useState(true);
  const [editingCmsId, setEditingCmsId] = useState<string | null>(null);
  const [confirmDeleteCms, setConfirmDeleteCms] = useState<CmsRow | null>(null);

  const fetchAll = useCallback(async () => {
    const [fRes, cRes] = await Promise.all([
      fetch('/api/admin/feature-flags', { cache: 'no-store' }),
      fetch('/api/admin/cms', { cache: 'no-store' }),
    ]);
    const fBody = await readApiJson<{ data?: FlagRow[]; error?: string }>(fRes, 'Could not load feature flags');
    const cBody = await readApiJson<{ data?: CmsRow[]; error?: string }>(cRes, 'Could not load CMS entries');
    setFlags(fBody.data ?? []);
    setCms(cBody.data ?? []);
  }, []);

  useEffect(() => {
    let cancelled = false;
    async function init() {
      try {
        const [fRes, cRes] = await Promise.all([
          fetch('/api/admin/feature-flags', { cache: 'no-store' }),
          fetch('/api/admin/cms', { cache: 'no-store' }),
        ]);
        if (cancelled) return;
        const fBody = await readApiJson<{ data?: FlagRow[]; error?: string }>(fRes, 'Could not load feature flags');
        const cBody = await readApiJson<{ data?: CmsRow[]; error?: string }>(cRes, 'Could not load CMS entries');
        if (!cancelled) {
          setFlags(fBody.data ?? []);
          setCms(cBody.data ?? []);
        }
      } catch (err) {
        if (!cancelled) setFeedback({ tone: 'err', text: err instanceof Error ? err.message : 'Failed to load flags & CMS.' });
      } finally {
        if (!cancelled) setInitialLoading(false);
      }
    }
    void init();
    return () => { cancelled = true; };
  }, [setFeedback]);

  async function saveFlag(e: React.FormEvent) {
    e.preventDefault();
    const targetKey = editingFlagKey ?? flagKey.trim();
    const ok = await runAction(
      'flag:save',
      editingFlagKey ? `Updating flag "${targetKey}"...` : `Creating flag "${targetKey}"...`,
      async () => {
        const res = await fetch('/api/admin/feature-flags', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ key: targetKey, description: flagDesc, defaultEnabled: flagEnabled }),
        });
        await readApiJson(res, 'Could not save feature flag');
        await fetchAll();
        return true;
      },
      `Feature flag "${targetKey}" saved.`
    );
    if (ok) {
      setEditingFlagKey(null);
      setFlagKey('');
      setFlagDesc('');
      setFlagEnabled(true);
    }
  }

  async function toggleFlag(f: FlagRow) {
    await runAction(
      `flag:toggle:${f.key}`,
      `Updating flag "${f.key}"...`,
      async () => {
        const res = await fetch('/api/admin/feature-flags', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ key: f.key, description: f.description, defaultEnabled: !f.default_enabled }),
        });
        await readApiJson(res, 'Could not toggle flag');
        await fetchAll();
      },
      `Flag "${f.key}" ${!f.default_enabled ? 'enabled' : 'disabled'}.`
    );
  }

  async function confirmDeleteFlagAction() {
    if (!confirmDeleteFlag) return;
    const key = confirmDeleteFlag.key;
    const ok = await runAction(
      `flag:delete:${key}`,
      `Deleting flag "${key}"...`,
      async () => {
        const res = await fetch(`/api/admin/feature-flags?key=${encodeURIComponent(key)}`, { method: 'DELETE' });
        await readApiJson(res, 'Could not delete feature flag');
        await fetchAll();
        return true;
      },
      `Flag "${key}" deleted.`
    );
    if (ok) setConfirmDeleteFlag(null);
  }

  async function saveCms(e: React.FormEvent) {
    e.preventDefault();
    let payload: Record<string, unknown>;
    try { payload = JSON.parse(cmsJson) as Record<string, unknown>; } catch {
      setFeedback({ tone: 'err', text: 'Invalid CMS JSON syntax.' });
      return;
    }
    const ok = await runAction(
      'cms:save',
      editingCmsId ? `Updating CMS entry "${cmsNs}/${cmsKey}"...` : `Creating CMS entry "${cmsNs}/${cmsKey}"...`,
      async () => {
        const res = await fetch('/api/admin/cms', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ namespace: cmsNs, entryKey: cmsKey, payload, isPublished: cmsPub }),
        });
        await readApiJson(res, 'Could not save CMS entry');
        await fetchAll();
        return true;
      },
      `CMS entry "${cmsNs}/${cmsKey}" saved.`
    );
    if (ok) {
      setEditingCmsId(null);
      setCmsKey('');
      setCmsJson('{"title":"Notice","body":""}');
    }
  }

  async function toggleCmsPublish(c: CmsRow) {
    await runAction(
      `cms:toggle:${c.id}`,
      `${c.is_published ? 'Unpublishing' : 'Publishing'} "${c.namespace}/${c.entry_key}"...`,
      async () => {
        const res = await fetch('/api/admin/cms', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ namespace: c.namespace, entryKey: c.entry_key, locale: c.locale, payload: c.payload, isPublished: !c.is_published }),
        });
        await readApiJson(res, 'Could not update CMS publish state');
        await fetchAll();
      },
      `CMS entry "${c.namespace}/${c.entry_key}" ${!c.is_published ? 'published' : 'moved to draft'}.`
    );
  }

  async function confirmDeleteCmsAction() {
    if (!confirmDeleteCms) return;
    const target = confirmDeleteCms;
    const ok = await runAction(
      `cms:delete:${target.id}`,
      `Deleting CMS entry "${target.namespace}/${target.entry_key}"...`,
      async () => {
        const res = await fetch(`/api/admin/cms?id=${encodeURIComponent(target.id)}`, { method: 'DELETE' });
        await readApiJson(res, 'Could not delete CMS entry');
        await fetchAll();
        return true;
      },
      `CMS entry "${target.namespace}/${target.entry_key}" deleted.`
    );
    if (ok) setConfirmDeleteCms(null);
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 text-lg font-bold">
          <Flag className="h-5 w-5 text-[#006B5C]" aria-hidden="true" />
          Feature Flags &amp; CMS Content (Full CRUD)
        </h2>
        <button
          type="button"
          disabled={isBusy}
          onClick={() => void runAction('refresh', 'Loading feature flags and CMS entries...', fetchAll, 'Flags and CMS refreshed.')}
          className="inline-flex items-center gap-1 rounded-lg border border-border bg-card px-3 py-1.5 text-xs hover:bg-muted disabled:opacity-60"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${busyKey === 'refresh' ? 'animate-spin' : ''}`} aria-hidden="true" />
          Refresh
        </button>
      </div>

      <AdminFeedbackBanner feedback={feedback} onDismiss={clearFeedback} />
      {initialLoading && <p className="text-sm text-muted-foreground">Loading flags &amp; CMS entries...</p>}

      <div className="grid gap-6 lg:grid-cols-2">
        <div className="space-y-4 rounded-xl border border-border bg-card p-5">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-bold">Module Feature Flags ({flags.length})</h3>
            {editingFlagKey && (
              <button type="button" onClick={() => { setEditingFlagKey(null); setFlagKey(''); setFlagDesc(''); }} className="text-xs text-muted-foreground underline">Cancel edit</button>
            )}
          </div>
          <form onSubmit={(e) => void saveFlag(e)} className="grid gap-2">
            <input required disabled={Boolean(editingFlagKey)} value={flagKey} onChange={(e) => setFlagKey(e.target.value)} placeholder="e.g. module.voice_calling" className="rounded-md border border-border bg-background px-3 py-1.5 font-mono text-xs disabled:opacity-60" />
            <input value={flagDesc} onChange={(e) => setFlagDesc(e.target.value)} placeholder="Description" className="rounded-md border border-border bg-background px-3 py-1.5 text-xs" />
            <div className="flex items-center justify-between">
              <label className="inline-flex items-center gap-1.5 text-xs"><input type="checkbox" checked={flagEnabled} onChange={(e) => setFlagEnabled(e.target.checked)} />Enabled</label>
              <button type="submit" disabled={isBusy} className="inline-flex items-center gap-1.5 rounded-md bg-[#006B5C] px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-60">
                {busyKey === 'flag:save' && <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />}
                {editingFlagKey ? 'Update Flag' : 'Save Flag'}
              </button>
            </div>
          </form>
          {confirmDeleteFlag && (
            <ConfirmActionBar
              title={`Delete Flag: ${confirmDeleteFlag.key}`}
              description="Removing this flag may affect modules checking its key."
              busy={busyKey === `flag:delete:${confirmDeleteFlag.key}`}
              onConfirm={() => void confirmDeleteFlagAction()}
              onCancel={() => setConfirmDeleteFlag(null)}
            />
          )}
          <ul className="divide-y divide-border text-xs">
            {flags.map((f) => (
              <li key={f.key} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <div className="min-w-0 flex-1"><p className="font-mono font-semibold">{f.key}</p><p className="text-muted-foreground">{f.description}</p></div>
                <div className="flex items-center gap-1.5">
                  <button type="button" disabled={isBusy} onClick={() => void toggleFlag(f)} className="rounded border border-border px-2 py-0.5 hover:bg-muted">
                    {busyKey === `flag:toggle:${f.key}` ? '...' : f.default_enabled ? 'Disable' : 'Enable'}
                  </button>
                  <button type="button" disabled={isBusy} aria-label={`Edit flag ${f.key}`} onClick={() => { setEditingFlagKey(f.key); setFlagKey(f.key); setFlagDesc(f.description); setFlagEnabled(f.default_enabled); }} className="rounded border border-border p-1 hover:bg-muted">
                    <Pencil className="h-3 w-3" aria-hidden="true" />
                  </button>
                  <button type="button" disabled={isBusy} aria-label={`Delete flag ${f.key}`} onClick={() => setConfirmDeleteFlag(f)} className="rounded border border-border p-1 text-[#BA1A1A] hover:bg-muted">
                    <Trash2 className="h-3 w-3" aria-hidden="true" />
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </div>

        <div className="space-y-4 rounded-xl border border-border bg-card p-5">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-bold">CMS Entries / Service Catalog ({cms.length})</h3>
            {editingCmsId && (
              <button type="button" onClick={() => { setEditingCmsId(null); setCmsKey(''); setCmsJson('{"title":"Notice","body":""}'); }} className="text-xs text-muted-foreground underline">Cancel edit</button>
            )}
          </div>
          <form onSubmit={(e) => void saveCms(e)} className="grid gap-2">
            <div className="grid grid-cols-2 gap-2">
              <select aria-label="CMS namespace" disabled={Boolean(editingCmsId)} value={cmsNs} onChange={(e) => setCmsNs(e.target.value)} className="rounded-md border border-border bg-background px-2.5 py-1.5 text-xs disabled:opacity-60">
                <option value="announcement">announcement</option>
                <option value="service_status">service_status</option>
                <option value="faq">faq</option>
                <option value="addon">addon</option>
                <option value="pricing">pricing</option>
              </select>
              <input required disabled={Boolean(editingCmsId)} value={cmsKey} onChange={(e) => setCmsKey(e.target.value)} placeholder="entry key" className="rounded-md border border-border bg-background px-2.5 py-1.5 font-mono text-xs disabled:opacity-60" />
            </div>
            <textarea aria-label="CMS JSON payload" rows={3} value={cmsJson} onChange={(e) => setCmsJson(e.target.value)} className="rounded-md border border-border bg-background p-2 font-mono text-xs" />
            <div className="flex items-center justify-between">
              <label className="inline-flex items-center gap-1.5 text-xs"><input type="checkbox" checked={cmsPub} onChange={(e) => setCmsPub(e.target.checked)} />Published</label>
              <button type="submit" disabled={isBusy} className="inline-flex items-center gap-1.5 rounded-md bg-[#006B5C] px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-60">
                {busyKey === 'cms:save' && <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />}
                {editingCmsId ? 'Update CMS Entry' : 'Save CMS Entry'}
              </button>
            </div>
          </form>
          {confirmDeleteCms && (
            <ConfirmActionBar
              title={`Delete CMS Entry: ${confirmDeleteCms.namespace}/${confirmDeleteCms.entry_key}`}
              description="This permanently removes the CMS entry from public and admin catalogs."
              busy={busyKey === `cms:delete:${confirmDeleteCms.id}`}
              onConfirm={() => void confirmDeleteCmsAction()}
              onCancel={() => setConfirmDeleteCms(null)}
            />
          )}
          <ul className="divide-y divide-border text-xs">
            {cms.map((c) => (
              <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <div><p className="font-mono font-semibold">{c.namespace}/{c.entry_key}</p></div>
                <div className="flex items-center gap-1.5">
                  <button type="button" disabled={isBusy} onClick={() => void toggleCmsPublish(c)} className="rounded border border-border px-2 py-0.5 hover:bg-muted">
                    {busyKey === `cms:toggle:${c.id}` ? '...' : c.is_published ? 'Unpublish' : 'Publish'}
                  </button>
                  <button type="button" disabled={isBusy} aria-label={`Edit CMS entry ${c.entry_key}`} onClick={() => { setEditingCmsId(c.id); setCmsNs(c.namespace); setCmsKey(c.entry_key); setCmsJson(JSON.stringify(c.payload, null, 2)); setCmsPub(c.is_published); }} className="rounded border border-border p-1 hover:bg-muted">
                    <Pencil className="h-3 w-3" aria-hidden="true" />
                  </button>
                  <button type="button" disabled={isBusy} aria-label={`Delete CMS entry ${c.entry_key}`} onClick={() => setConfirmDeleteCms(c)} className="rounded border border-border p-1 text-[#BA1A1A] hover:bg-muted">
                    <Trash2 className="h-3 w-3" aria-hidden="true" />
                  </button>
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
  const [initialLoading, setInitialLoading] = useState(true);
  const { busyKey, isBusy, feedback, setFeedback, clearFeedback, runAction } = useAdminAction();

  const [key, setKey] = useState('');
  const [category, setCategory] = useState('general');
  const [label, setLabel] = useState('');
  const [valueStr, setValueStr] = useState('{"value":""}');
  const [isPublic, setIsPublic] = useState(false);
  const [confirmDeleteSetting, setConfirmDeleteSetting] = useState<SettingRow | null>(null);

  const fetchAll = useCallback(async () => {
    const res = await fetch('/api/admin/settings', { cache: 'no-store' });
    const body = await readApiJson<{ data?: SettingRow[]; error?: string }>(res, 'Could not load settings');
    setSettings(body.data ?? []);
    return (body.data ?? []).length;
  }, []);

  useEffect(() => {
    let cancelled = false;
    async function init() {
      try {
        const res = await fetch('/api/admin/settings', { cache: 'no-store' });
        const body = await readApiJson<{ data?: SettingRow[]; error?: string }>(res, 'Could not load settings');
        if (!cancelled) setSettings(body.data ?? []);
      } catch (err) {
        if (!cancelled) setFeedback({ tone: 'err', text: err instanceof Error ? err.message : 'Failed to load settings.' });
      } finally {
        if (!cancelled) setInitialLoading(false);
      }
    }
    void init();
    return () => { cancelled = true; };
  }, [setFeedback]);

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    let valueJson: Record<string, unknown>;
    try { valueJson = JSON.parse(valueStr) as Record<string, unknown>; } catch {
      setFeedback({ tone: 'err', text: 'Setting value must be valid JSON.' });
      return;
    }
    await runAction(
      'setting:save',
      `Saving setting "${key}"...`,
      async () => {
        const res = await fetch('/api/admin/settings', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ key, category, label, valueJson, isPublic }),
        });
        await readApiJson(res, 'Could not save setting');
        await fetchAll();
      },
      `Setting "${key}" saved successfully.`
    );
  }

  async function confirmDeleteSettingAction() {
    if (!confirmDeleteSetting) return;
    const targetKey = confirmDeleteSetting.key;
    const ok = await runAction(
      `setting:delete:${targetKey}`,
      `Deleting setting "${targetKey}"...`,
      async () => {
        const res = await fetch(`/api/admin/settings?key=${encodeURIComponent(targetKey)}`, { method: 'DELETE' });
        await readApiJson(res, 'Could not delete setting');
        await fetchAll();
        return true;
      },
      `Setting "${targetKey}" deleted.`
    );
    if (ok) setConfirmDeleteSetting(null);
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 text-lg font-bold">
          <Settings className="h-5 w-5 text-[#006B5C]" aria-hidden="true" />
          Platform Settings &amp; Configuration (Full CRUD)
        </h2>
        <button
          type="button"
          disabled={isBusy}
          onClick={() => void runAction('refresh', 'Loading platform settings...', fetchAll, (n) => `Loaded ${n} platform settings.`)}
          className="inline-flex items-center gap-1 rounded-lg border border-border bg-card px-3 py-1.5 text-xs hover:bg-muted disabled:opacity-60"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${busyKey === 'refresh' ? 'animate-spin' : ''}`} aria-hidden="true" />
          Refresh
        </button>
      </div>

      <AdminFeedbackBanner feedback={feedback} onDismiss={clearFeedback} />
      {initialLoading && <p className="text-sm text-muted-foreground">Loading platform settings...</p>}

      <form onSubmit={(e) => void handleSave(e)} className="grid gap-3 rounded-xl border border-border bg-card p-5 sm:grid-cols-2 lg:grid-cols-4">
        <input required value={key} onChange={(e) => setKey(e.target.value)} placeholder="setting.key" className="rounded-md border border-border bg-background px-3 py-2 font-mono text-xs" />
        <input required value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Display Label" className="rounded-md border border-border bg-background px-3 py-2 text-xs" />
        <select aria-label="Setting category" value={category} onChange={(e) => setCategory(e.target.value)} className="rounded-md border border-border bg-background px-3 py-2 text-xs">
          {['general', 'brand', 'security', 'billing', 'backups', 'notifications', 'compliance'].map((c) => <option key={c} value={c}>{c}</option>)}
        </select>
        <input required value={valueStr} onChange={(e) => setValueStr(e.target.value)} placeholder='{"value": true}' className="rounded-md border border-border bg-background px-3 py-2 font-mono text-xs" />
        <div className="sm:col-span-2 lg:col-span-4 flex items-center justify-between">
          <label className="inline-flex items-center gap-1.5 text-xs"><input type="checkbox" checked={isPublic} onChange={(e) => setIsPublic(e.target.checked)} />Public readable</label>
          <button type="submit" disabled={isBusy} className="inline-flex items-center gap-1.5 rounded-md bg-[#006B5C] px-4 py-2 text-xs font-semibold text-white disabled:opacity-60">
            {busyKey === 'setting:save' && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
            {busyKey === 'setting:save' ? 'Saving...' : 'Save / Update Setting'}
          </button>
        </div>
      </form>

      {confirmDeleteSetting && (
        <ConfirmActionBar
          title={`Delete Setting: ${confirmDeleteSetting.key}`}
          description="Verify no runtime module expects this setting before deleting."
          busy={busyKey === `setting:delete:${confirmDeleteSetting.key}`}
          onConfirm={() => void confirmDeleteSettingAction()}
          onCancel={() => setConfirmDeleteSetting(null)}
        />
      )}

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
                <td className="px-4 py-2.5">
                  <div className="flex gap-1.5">
                    <button type="button" disabled={isBusy} onClick={() => { setKey(s.key); setCategory(s.category); setLabel(s.label); setValueStr(JSON.stringify(s.value_json)); setIsPublic(s.is_public); }} className="rounded border border-border px-2 py-1 text-xs hover:bg-muted">Edit</button>
                    <button type="button" disabled={isBusy} onClick={() => setConfirmDeleteSetting(s)} className="rounded border border-border px-2 py-1 text-xs text-[#BA1A1A] hover:bg-muted">Delete</button>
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
