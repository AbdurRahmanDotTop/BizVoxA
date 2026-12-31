'use client';

import { useCallback, useEffect, useState } from 'react';
import { RefreshCw, ShieldCheck, Trash2 } from 'lucide-react';
import type { TenantRow } from './types';

interface FeatureRow { key: string; description: string; default_enabled: boolean; }
interface PlanSummary { id: string; code: string; name: string; }
interface PlanFeatureRow { plan_id: string; feature_key: string; enabled: boolean; limit_value: number | null; }
interface OverrideRow { tenant_id: string; feature_key: string; enabled: boolean | null; limit_value: number | null; notes: string; }

export function EntitlementsPanel() {
  const [features, setFeatures] = useState<FeatureRow[]>([]);
  const [plans, setPlans] = useState<PlanSummary[]>([]);
  const [planFeatures, setPlanFeatures] = useState<PlanFeatureRow[]>([]);
  const [overrides, setOverrides] = useState<OverrideRow[]>([]);
  const [tenants, setTenants] = useState<TenantRow[]>([]);
  const [selectedPlanId, setSelectedPlanId] = useState('');
  const [feedback, setFeedback] = useState<string | null>(null);

  // Tenant override form
  const [ovTenantId, setOvTenantId] = useState('');
  const [ovFeatureKey, setOvFeatureKey] = useState('');
  const [ovEnabled, setOvEnabled] = useState<'inherit' | 'true' | 'false'>('true');
  const [ovLimit, setOvLimit] = useState('');
  const [ovNotes, setOvNotes] = useState('');

  const load = useCallback(async () => {
    const [eRes, tRes] = await Promise.all([
      fetch('/api/admin/entitlements', { cache: 'no-store' }),
      fetch('/api/admin/tenants', { cache: 'no-store' }),
    ]);
    if (eRes.ok) {
      const b = (await eRes.json()) as { features: FeatureRow[]; plans: PlanSummary[]; planFeatures: PlanFeatureRow[]; overrides: OverrideRow[] };
      setFeatures(b.features);
      setPlans(b.plans);
      setPlanFeatures(b.planFeatures);
      setOverrides(b.overrides);
      if (!selectedPlanId && b.plans[0]) setSelectedPlanId(b.plans[0].id);
      if (!ovFeatureKey && b.features[0]) setOvFeatureKey(b.features[0].key);
    }
    if (tRes.ok) setTenants(((await tRes.json()) as { data?: TenantRow[] }).data ?? []);
  }, [ovFeatureKey, selectedPlanId]);

  useEffect(() => {
    let cancelled = false;
    async function init() {
      const [eRes, tRes] = await Promise.all([
        fetch('/api/admin/entitlements', { cache: 'no-store' }),
        fetch('/api/admin/tenants', { cache: 'no-store' }),
      ]);
      if (cancelled) return;
      if (eRes.ok) {
        const b = (await eRes.json()) as { features: FeatureRow[]; plans: PlanSummary[]; planFeatures: PlanFeatureRow[]; overrides: OverrideRow[] };
        setFeatures(b.features);
        setPlans(b.plans);
        setPlanFeatures(b.planFeatures);
        setOverrides(b.overrides);
        if (b.plans[0]) setSelectedPlanId(b.plans[0].id);
        if (b.features[0]) setOvFeatureKey(b.features[0].key);
      }
      if (tRes.ok) setTenants(((await tRes.json()) as { data?: TenantRow[] }).data ?? []);
    }
    void init();
    return () => { cancelled = true; };
  }, []);

  async function savePlanFeature(featureKey: string, enabled: boolean, limitValue: number | null) {
    if (!selectedPlanId) return;
    setFeedback(null);
    const res = await fetch('/api/admin/entitlements', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ kind: 'plan_feature', planId: selectedPlanId, featureKey, enabled, limitValue }),
    });
    if (res.ok) { setFeedback(`Updated ${featureKey} for selected plan.`); await load(); }
  }

  async function saveOverride(e: React.FormEvent) {
    e.preventDefault();
    setFeedback(null);
    const res = await fetch('/api/admin/entitlements', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        kind: 'tenant_override',
        tenantId: ovTenantId,
        featureKey: ovFeatureKey,
        enabled: ovEnabled === 'inherit' ? null : ovEnabled === 'true',
        limitValue: ovLimit.trim() === '' ? null : Number(ovLimit),
        notes: ovNotes,
      }),
    });
    if (res.ok) { setOvNotes(''); setOvLimit(''); setFeedback('Tenant feature override saved.'); await load(); }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 text-lg font-bold"><ShieldCheck className="h-5 w-5 text-[#006B5C]" aria-hidden="true" />Plan Features, Limits &amp; Tenant Overrides</h2>
          <p className="text-xs text-muted-foreground">Control every service &amp; quota per plan, or override individually for any registered company (zero code changes).</p>
        </div>
        <button type="button" onClick={() => void load()} className="inline-flex items-center gap-1 rounded-lg border border-border bg-card px-3 py-1.5 text-xs"><RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />Refresh</button>
      </div>

      {feedback && <div role="status" className="rounded-lg border border-border bg-muted/60 px-4 py-2 text-sm">{feedback}</div>}

      <div className="rounded-xl border border-border bg-card p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-bold">Plan-Wise Feature Allocation</h3>
          <select aria-label="Select plan for entitlement editing" value={selectedPlanId} onChange={(e) => setSelectedPlanId(e.target.value)} className="rounded-md border border-border bg-background px-3 py-1.5 text-xs font-semibold">
            {plans.map((p) => <option key={p.id} value={p.id}>{p.name} ({p.code})</option>)}
          </select>
        </div>

        <div className="overflow-x-auto" tabIndex={0} aria-label="Plan entitlements table">
          <table className="w-full min-w-[680px] text-left text-xs">
            <thead className="border-b border-border bg-muted/40 uppercase text-muted-foreground">
              <tr><th className="px-3 py-2">Feature / Service</th><th className="px-3 py-2">Enabled</th><th className="px-3 py-2">Limit (blank = unlimited)</th><th className="px-3 py-2">Action</th></tr>
            </thead>
            <tbody className="divide-y divide-border/60">
              {features.map((f) => {
                const pf = planFeatures.find((x) => x.plan_id === selectedPlanId && x.feature_key === f.key);
                const enabled = pf ? pf.enabled : f.default_enabled;
                const limit = pf?.limit_value ?? null;
                return (
                  <tr key={f.key}>
                    <td className="px-3 py-2.5"><p className="font-mono font-semibold">{f.key}</p><p className="text-[11px] text-muted-foreground">{f.description}</p></td>
                    <td className="px-3 py-2.5 font-mono">{enabled ? 'ON' : 'OFF'}</td>
                    <td className="px-3 py-2.5 font-mono">{limit === null ? 'Unlimited' : limit}</td>
                    <td className="px-3 py-2.5">
                      <button type="button" onClick={() => void savePlanFeature(f.key, !enabled, limit)} className="rounded border border-border px-2.5 py-1 hover:bg-muted">
                        {enabled ? 'Disable' : 'Enable'}
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      <form onSubmit={(e) => void saveOverride(e)} className="grid gap-3 rounded-xl border border-border bg-card p-5 sm:grid-cols-2 lg:grid-cols-5">
        <h3 className="sm:col-span-2 lg:col-span-5 text-sm font-bold">Tenant-Specific Feature / Limit Override</h3>
        <select required aria-label="Override target company" value={ovTenantId} onChange={(e) => setOvTenantId(e.target.value)} className="rounded-md border border-border bg-background px-3 py-2 text-xs">
          <option value="">Select company...</option>
          {tenants.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
        </select>
        <select required aria-label="Override feature" value={ovFeatureKey} onChange={(e) => setOvFeatureKey(e.target.value)} className="rounded-md border border-border bg-background px-3 py-2 font-mono text-xs">
          {features.map((f) => <option key={f.key} value={f.key}>{f.key}</option>)}
        </select>
        <select aria-label="Override state" value={ovEnabled} onChange={(e) => setOvEnabled(e.target.value as typeof ovEnabled)} className="rounded-md border border-border bg-background px-3 py-2 text-xs">
          <option value="true">Force Enable</option>
          <option value="false">Force Disable</option>
          <option value="inherit">Inherit Plan</option>
        </select>
        <input type="number" min={0} value={ovLimit} onChange={(e) => setOvLimit(e.target.value)} placeholder="Custom limit (blank=inherit)" className="rounded-md border border-border bg-background px-3 py-2 font-mono text-xs" />
        <button type="submit" className="rounded-md bg-[#006B5C] px-4 py-2 text-xs font-semibold text-white">Save Override</button>
        <input value={ovNotes} onChange={(e) => setOvNotes(e.target.value)} placeholder="Reason / approval note" className="sm:col-span-2 lg:col-span-5 rounded-md border border-border bg-background px-3 py-2 text-xs" />
      </form>

      <div className="rounded-xl border border-border bg-card p-5">
        <h3 className="text-sm font-bold">Active Tenant Overrides ({overrides.length})</h3>
        <ul className="mt-3 divide-y divide-border text-xs">
          {overrides.length === 0 ? <li className="py-2 text-muted-foreground">No per-tenant overrides configured yet.</li> : overrides.map((o) => {
            const tName = tenants.find((t) => t.id === o.tenant_id)?.name ?? o.tenant_id.slice(0, 8);
            return (
              <li key={`${o.tenant_id}:${o.feature_key}`} className="flex items-center justify-between py-2">
                <div><span className="font-semibold">{tName}</span> · <span className="font-mono">{o.feature_key}</span> → {o.enabled === null ? 'inherit' : o.enabled ? 'FORCE ON' : 'FORCE OFF'} {o.limit_value !== null ? `(limit ${o.limit_value})` : ''}</div>
                <button type="button" aria-label={`Delete override ${o.feature_key}`} onClick={() => void fetch(`/api/admin/entitlements?tenantId=${o.tenant_id}&featureKey=${encodeURIComponent(o.feature_key)}`, { method: 'DELETE' }).then(() => load())} className="rounded border border-border p-1 text-[#BA1A1A]"><Trash2 className="h-3.5 w-3.5" aria-hidden="true" /></button>
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}
