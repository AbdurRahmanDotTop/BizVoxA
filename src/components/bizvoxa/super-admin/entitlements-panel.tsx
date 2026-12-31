'use client';

import { useCallback, useEffect, useState } from 'react';
import { Loader2, Pencil, Plus, RefreshCw, Save, ShieldCheck, Trash2, X } from 'lucide-react';
import { AdminFeedbackBanner, ConfirmActionBar, readApiJson, useAdminAction } from './admin-ui';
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
  const [limitDrafts, setLimitDrafts] = useState<Record<string, string>>({});
  const [initialLoading, setInitialLoading] = useState(true);

  const { busyKey, isBusy, feedback, setFeedback, clearFeedback, runAction } = useAdminAction();

  // Feature definition create / edit / delete state
  const [defKey, setDefKey] = useState('');
  const [defDesc, setDefDesc] = useState('');
  const [defDefaultEnabled, setDefDefaultEnabled] = useState(false);
  const [defSeedPlans, setDefSeedPlans] = useState(true);
  const [defLimit, setDefLimit] = useState('');
  const [editingFeatureKey, setEditingFeatureKey] = useState<string | null>(null);
  const [confirmDeleteFeature, setConfirmDeleteFeature] = useState<FeatureRow | null>(null);

  // Tenant override form create / edit / delete state
  const [ovTenantId, setOvTenantId] = useState('');
  const [ovFeatureKey, setOvFeatureKey] = useState('');
  const [ovEnabled, setOvEnabled] = useState<'inherit' | 'true' | 'false'>('true');
  const [ovLimit, setOvLimit] = useState('');
  const [ovNotes, setOvNotes] = useState('');
  const [editingOverride, setEditingOverride] = useState(false);
  const [confirmDeleteOverride, setConfirmDeleteOverride] = useState<OverrideRow | null>(null);

  const applyPayload = useCallback(
    (b: { features: FeatureRow[]; plans: PlanSummary[]; planFeatures: PlanFeatureRow[]; overrides: OverrideRow[] }, tList: TenantRow[]) => {
      setFeatures(b.features);
      setPlans(b.plans);
      setPlanFeatures(b.planFeatures);
      setOverrides(b.overrides);
      setTenants(tList);
      setSelectedPlanId((prev) => prev || b.plans[0]?.id || '');
      setOvFeatureKey((prev) => prev || b.features[0]?.key || '');
      const drafts: Record<string, string> = {};
      for (const pf of b.planFeatures) {
        drafts[`${pf.plan_id}:${pf.feature_key}`] = pf.limit_value === null ? '' : String(pf.limit_value);
      }
      setLimitDrafts(drafts);
    },
    []
  );

  const fetchAll = useCallback(async () => {
    const [eRes, tRes] = await Promise.all([
      fetch('/api/admin/entitlements', { cache: 'no-store' }),
      fetch('/api/admin/tenants', { cache: 'no-store' }),
    ]);
    const b = await readApiJson<{
      features: FeatureRow[];
      plans: PlanSummary[];
      planFeatures: PlanFeatureRow[];
      overrides: OverrideRow[];
      error?: string;
    }>(eRes, 'Could not load entitlements');
    const t = await readApiJson<{ data?: TenantRow[]; error?: string }>(tRes, 'Could not load companies');
    applyPayload(b, t.data ?? []);
    return b.features.length;
  }, [applyPayload]);

  const load = useCallback(async () => {
    await runAction(
      'refresh',
      'Loading entitlements and tenant overrides...',
      fetchAll,
      (count) => `Loaded ${count} feature entitlements.`
    );
  }, [fetchAll, runAction]);

  useEffect(() => {
    let cancelled = false;
    async function init() {
      try {
        const [eRes, tRes] = await Promise.all([
          fetch('/api/admin/entitlements', { cache: 'no-store' }),
          fetch('/api/admin/tenants', { cache: 'no-store' }),
        ]);
        if (cancelled) return;
        const b = await readApiJson<{
          features: FeatureRow[];
          plans: PlanSummary[];
          planFeatures: PlanFeatureRow[];
          overrides: OverrideRow[];
          error?: string;
        }>(eRes, 'Could not load entitlements');
        const t = await readApiJson<{ data?: TenantRow[]; error?: string }>(tRes, 'Could not load companies');
        if (!cancelled) applyPayload(b, t.data ?? []);
      } catch (err) {
        if (!cancelled) {
          setFeedback({ tone: 'err', text: err instanceof Error ? err.message : 'Failed to load entitlements.' });
        }
      } finally {
        if (!cancelled) setInitialLoading(false);
      }
    }
    void init();
    return () => { cancelled = true; };
  }, [applyPayload, setFeedback]);

  async function savePlanFeature(featureKey: string, enabled: boolean, limitRaw: string) {
    if (!selectedPlanId) return;
    const trimmed = limitRaw.trim();
    if (trimmed !== '' && (!/^\d+$/.test(trimmed) || Number(trimmed) < 0)) {
      setFeedback({ tone: 'err', text: 'Quota limit must be a non-negative whole number or left blank.' });
      return;
    }
    const limitValue = trimmed === '' ? null : Number(trimmed);
    const planLabel = plans.find((p) => p.id === selectedPlanId)?.name ?? 'selected plan';

    await runAction(
      `pf:${featureKey}`,
      `Updating "${featureKey}" for ${planLabel}...`,
      async () => {
        const res = await fetch('/api/admin/entitlements', {
          method: 'PUT',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ kind: 'plan_feature', planId: selectedPlanId, featureKey, enabled, limitValue }),
        });
        await readApiJson(res, 'Could not update plan entitlement');
        await fetchAll();
      },
      `Saved "${featureKey}" (${enabled ? 'ON' : 'OFF'}, limit: ${limitValue === null ? 'no cap set' : limitValue}) for ${planLabel}.`
    );
  }

  async function saveFeatureDefinition(e: React.FormEvent) {
    e.preventDefault();
    const isEdit = Boolean(editingFeatureKey);
    const trimmedLimit = defLimit.trim();
    if (!isEdit && trimmedLimit !== '' && (!/^\d+$/.test(trimmedLimit) || Number(trimmedLimit) < 0)) {
      setFeedback({ tone: 'err', text: 'Default quota limit must be a whole number or blank.' });
      return;
    }
    const targetKey = isEdit ? editingFeatureKey! : defKey.trim().toLowerCase();

    const ok = await runAction(
      'feature-def:save',
      isEdit ? `Updating feature "${targetKey}"...` : `Creating feature "${targetKey}"...`,
      async () => {
        const res = await fetch('/api/admin/entitlements', {
          method: isEdit ? 'PATCH' : 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(
            isEdit
              ? { key: targetKey, description: defDesc.trim(), defaultEnabled: defDefaultEnabled }
              : {
                  key: targetKey,
                  description: defDesc.trim(),
                  defaultEnabled: defDefaultEnabled,
                  seedAllPlans: defSeedPlans,
                  defaultLimitValue: trimmedLimit === '' ? null : Number(trimmedLimit),
                }
          ),
        });
        await readApiJson(res, isEdit ? 'Could not update feature definition' : 'Could not create feature definition');
        await fetchAll();
        return targetKey;
      },
      isEdit ? `Feature "${targetKey}" updated successfully.` : `Feature "${targetKey}" created and synced.`
    );
    if (ok) {
      setEditingFeatureKey(null);
      setDefKey('');
      setDefDesc('');
      setDefDefaultEnabled(false);
      setDefLimit('');
    }
  }

  async function confirmDeleteFeatureDef() {
    if (!confirmDeleteFeature) return;
    const targetKey = confirmDeleteFeature.key;
    const ok = await runAction(
      `feature-def:delete:${targetKey}`,
      `Deleting feature "${targetKey}" and linked allocations...`,
      async () => {
        const res = await fetch(`/api/admin/entitlements?deleteFeatureKey=${encodeURIComponent(targetKey)}`, { method: 'DELETE' });
        await readApiJson(res, 'Could not delete feature definition');
        await fetchAll();
        return targetKey;
      },
      `Feature "${targetKey}" deleted cleanly.`
    );
    if (ok) {
      setConfirmDeleteFeature(null);
      if (editingFeatureKey === targetKey) {
        setEditingFeatureKey(null);
        setDefKey('');
        setDefDesc('');
      }
    }
  }

  async function saveOverride(e: React.FormEvent) {
    e.preventDefault();
    if (!ovTenantId || !ovFeatureKey) {
      setFeedback({ tone: 'err', text: 'Select both a company and a feature before saving.' });
      return;
    }
    const trimmedLimit = ovLimit.trim();
    if (trimmedLimit !== '' && (!/^\d+$/.test(trimmedLimit) || Number(trimmedLimit) < 0)) {
      setFeedback({ tone: 'err', text: 'Override quota limit must be a non-negative whole number or blank.' });
      return;
    }
    const tName = tenants.find((t) => t.id === ovTenantId)?.name ?? 'company';
    const ok = await runAction(
      'override:save',
      `Saving override for ${tName} (${ovFeatureKey})...`,
      async () => {
        const res = await fetch('/api/admin/entitlements', {
          method: 'PUT',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            kind: 'tenant_override',
            tenantId: ovTenantId,
            featureKey: ovFeatureKey,
            enabled: ovEnabled === 'inherit' ? null : ovEnabled === 'true',
            limitValue: trimmedLimit === '' ? null : Number(trimmedLimit),
            notes: ovNotes.trim(),
          }),
        });
        await readApiJson(res, 'Could not save tenant override');
        await fetchAll();
        return true;
      },
      `Override saved for ${tName} → ${ovFeatureKey}.`
    );
    if (ok) {
      setEditingOverride(false);
      setOvNotes('');
      setOvLimit('');
    }
  }

  async function confirmDeleteTenantOverride() {
    if (!confirmDeleteOverride) return;
    const { tenant_id, feature_key } = confirmDeleteOverride;
    const tName = tenants.find((t) => t.id === tenant_id)?.name ?? tenant_id.slice(0, 8);
    const ok = await runAction(
      `override:delete:${tenant_id}:${feature_key}`,
      `Removing override "${feature_key}" for ${tName}...`,
      async () => {
        const res = await fetch(
          `/api/admin/entitlements?tenantId=${encodeURIComponent(tenant_id)}&featureKey=${encodeURIComponent(feature_key)}`,
          { method: 'DELETE' }
        );
        await readApiJson(res, 'Could not delete tenant override');
        await fetchAll();
        return true;
      },
      `Removed override "${feature_key}" for ${tName}.`
    );
    if (ok) setConfirmDeleteOverride(null);
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 text-lg font-bold">
            <ShieldCheck className="h-5 w-5 text-[#006B5C]" aria-hidden="true" />
            Plan Features, Limits &amp; Tenant Overrides (Full CRUD)
          </h2>
          <p className="text-xs text-muted-foreground">
            Create/edit/delete feature definitions, tune plan-wise toggles and quota caps, or override individually per company with full audit logging.
          </p>
        </div>
        <button
          type="button"
          disabled={isBusy}
          aria-busy={busyKey === 'refresh'}
          onClick={() => void load()}
          className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-card px-3 py-1.5 text-xs font-medium hover:bg-muted disabled:opacity-60"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${busyKey === 'refresh' ? 'animate-spin' : ''}`} aria-hidden="true" />
          {busyKey === 'refresh' ? 'Refreshing...' : 'Refresh'}
        </button>
      </div>

      <AdminFeedbackBanner feedback={feedback} onDismiss={clearFeedback} />

      {initialLoading && (
        <div className="flex items-center gap-2 rounded-xl border border-border bg-card p-6 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin text-[#006B5C]" aria-hidden="true" />
          Loading entitlements, plans, and tenant overrides...
        </div>
      )}

      {/* 1. Plan-Wise Feature Allocation & Inline Quota Cap Editor */}
      <div className="space-y-4 rounded-xl border border-border bg-card p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-bold">Plan-Wise Feature Allocation ({features.length})</h3>
            <p className="text-[11px] text-muted-foreground">Edit quota cap inline and click Save, or toggle ON/OFF instantly.</p>
          </div>
          <select
            aria-label="Select plan for entitlement editing"
            value={selectedPlanId}
            onChange={(e) => setSelectedPlanId(e.target.value)}
            className="rounded-md border border-border bg-background px-3 py-1.5 text-xs font-semibold"
          >
            {plans.map((p) => (
              <option key={p.id} value={p.id}>{p.name} ({p.code})</option>
            ))}
          </select>
        </div>

        <div className="overflow-x-auto" tabIndex={0} aria-label="Plan entitlements table">
          <table className="w-full min-w-[780px] text-left text-xs">
            <thead className="border-b border-border bg-muted/40 uppercase text-muted-foreground">
              <tr>
                <th className="px-3 py-2">Feature / Service</th>
                <th className="px-3 py-2">Status</th>
                <th className="px-3 py-2">Quota Limit (blank = no cap)</th>
                <th className="px-3 py-2">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border/60">
              {features.length === 0 ? (
                <tr><td colSpan={4} className="px-3 py-4 text-muted-foreground">No feature definitions configured yet.</td></tr>
              ) : (
                features.map((f) => {
                  const pf = planFeatures.find((x) => x.plan_id === selectedPlanId && x.feature_key === f.key);
                  const enabled = pf ? pf.enabled : f.default_enabled;
                  const draftKey = `${selectedPlanId}:${f.key}`;
                  const draftVal = limitDrafts[draftKey] ?? (pf?.limit_value === null || pf?.limit_value === undefined ? '' : String(pf.limit_value));
                  const rowBusy = busyKey === `pf:${f.key}`;
                  return (
                    <tr key={f.key}>
                      <td className="px-3 py-2.5">
                        <p className="font-mono font-semibold text-foreground">{f.key}</p>
                        <p className="text-[11px] text-muted-foreground">{f.description}</p>
                      </td>
                      <td className="px-3 py-2.5">
                        <span
                          className={`inline-flex rounded-full px-2 py-0.5 font-mono text-[11px] font-semibold ${
                            enabled ? 'bg-[#E6F4EE] text-[#00473D]' : 'bg-muted text-muted-foreground'
                          }`}
                        >
                          {enabled ? 'ON' : 'OFF'}
                        </span>
                      </td>
                      <td className="px-3 py-2.5">
                        <div className="flex items-center gap-1.5">
                          <input
                            type="number"
                            min={0}
                            aria-label={`Quota limit for ${f.key}`}
                            value={draftVal}
                            onChange={(e) => setLimitDrafts((prev) => ({ ...prev, [draftKey]: e.target.value }))}
                            placeholder="No cap set"
                            className="w-28 rounded-md border border-border bg-background px-2 py-1 font-mono text-xs"
                          />
                          <button
                            type="button"
                            disabled={rowBusy || !selectedPlanId}
                            aria-busy={rowBusy}
                            onClick={() => void savePlanFeature(f.key, enabled, draftVal)}
                            className="inline-flex items-center gap-1 rounded border border-border px-2 py-1 text-[11px] font-semibold hover:bg-muted disabled:opacity-60"
                          >
                            {rowBusy ? <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" /> : <Save className="h-3 w-3" aria-hidden="true" />}
                            Save
                          </button>
                        </div>
                      </td>
                      <td className="px-3 py-2.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <button
                            type="button"
                            disabled={rowBusy || !selectedPlanId}
                            aria-busy={rowBusy}
                            onClick={() => void savePlanFeature(f.key, !enabled, draftVal)}
                            className={`rounded border px-2.5 py-1 text-[11px] font-semibold disabled:opacity-60 ${
                              enabled
                                ? 'border-border hover:bg-muted'
                                : 'border-[#006B5C]/40 bg-[#E6F4EE] text-[#00473D] hover:bg-[#D4EBE2]'
                            }`}
                          >
                            {rowBusy ? 'Saving...' : enabled ? 'Disable' : 'Enable'}
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            aria-label={`Edit definition ${f.key}`}
                            onClick={() => {
                              setEditingFeatureKey(f.key);
                              setDefKey(f.key);
                              setDefDesc(f.description);
                              setDefDefaultEnabled(f.default_enabled);
                            }}
                            className="rounded border border-border p-1 hover:bg-muted"
                          >
                            <Pencil className="h-3 w-3" aria-hidden="true" />
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            aria-label={`Delete definition ${f.key}`}
                            onClick={() => setConfirmDeleteFeature(f)}
                            className="rounded border border-border p-1 text-[#BA1A1A] hover:bg-muted"
                          >
                            <Trash2 className="h-3 w-3" aria-hidden="true" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {confirmDeleteFeature && (
          <ConfirmActionBar
            title={`Delete Feature Definition: ${confirmDeleteFeature.key}`}
            description="This removes the feature key, its plan-wise allocations, and any per-tenant overrides for it. This action is audited."
            confirmLabel="Delete Feature"
            busy={busyKey === `feature-def:delete:${confirmDeleteFeature.key}`}
            onConfirm={() => void confirmDeleteFeatureDef()}
            onCancel={() => setConfirmDeleteFeature(null)}
          />
        )}
      </div>

      {/* 2. Create / Edit Feature Definition */}
      <form onSubmit={(e) => void saveFeatureDefinition(e)} className="grid gap-3 rounded-xl border border-border bg-card p-5 sm:grid-cols-2 lg:grid-cols-4">
        <div className="sm:col-span-2 lg:col-span-4 flex items-center justify-between">
          <h3 className="flex items-center gap-1.5 text-sm font-bold">
            {editingFeatureKey ? <Pencil className="h-4 w-4 text-[#006B5C]" aria-hidden="true" /> : <Plus className="h-4 w-4 text-[#006B5C]" aria-hidden="true" />}
            {editingFeatureKey ? `Edit Feature Definition: ${editingFeatureKey}` : 'Create New Feature / Service Definition'}
          </h3>
          {editingFeatureKey && (
            <button
              type="button"
              onClick={() => { setEditingFeatureKey(null); setDefKey(''); setDefDesc(''); setDefDefaultEnabled(false); }}
              className="inline-flex items-center gap-1 text-xs font-semibold text-muted-foreground hover:underline"
            >
              <X className="h-3 w-3" aria-hidden="true" />Cancel edit
            </button>
          )}
        </div>
        <label className="text-xs font-medium">
          Feature Key
          <input
            required
            disabled={Boolean(editingFeatureKey)}
            pattern="^[a-z][a-z0-9_.\-]{1,80}$"
            value={defKey}
            onChange={(e) => setDefKey(e.target.value.toLowerCase())}
            placeholder="e.g. custom_reports"
            className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 font-mono text-xs disabled:opacity-60"
          />
        </label>
        <label className="sm:col-span-1 lg:col-span-2 text-xs font-medium">
          Description
          <input
            required
            minLength={2}
            value={defDesc}
            onChange={(e) => setDefDesc(e.target.value)}
            placeholder="Explain what this capability unlocks for tenants"
            className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-xs"
          />
        </label>
        {!editingFeatureKey ? (
          <label className="text-xs font-medium">
            Default Quota (blank = no cap)
            <input
              type="number"
              min={0}
              value={defLimit}
              onChange={(e) => setDefLimit(e.target.value)}
              placeholder="No cap set"
              className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 font-mono text-xs"
            />
          </label>
        ) : (
          <div />
        )}
        <div className="sm:col-span-2 lg:col-span-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap gap-4 text-xs">
            <label className="inline-flex items-center gap-1.5">
              <input type="checkbox" checked={defDefaultEnabled} onChange={(e) => setDefDefaultEnabled(e.target.checked)} />
              Enabled by default
            </label>
            {!editingFeatureKey && (
              <label className="inline-flex items-center gap-1.5">
                <input type="checkbox" checked={defSeedPlans} onChange={(e) => setDefSeedPlans(e.target.checked)} />
                Auto-add row to all existing plans
              </label>
            )}
          </div>
          <button
            type="submit"
            disabled={isBusy}
            aria-busy={busyKey === 'feature-def:save'}
            className="inline-flex items-center gap-1.5 rounded-md bg-[#006B5C] px-4 py-2 text-xs font-semibold text-white hover:bg-[#00584B] disabled:opacity-60"
          >
            {busyKey === 'feature-def:save' && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
            {busyKey === 'feature-def:save' ? 'Saving...' : editingFeatureKey ? 'Update Feature' : 'Create Feature'}
          </button>
        </div>
      </form>

      {/* 3. Tenant-Specific Feature / Limit Override Form */}
      <form onSubmit={(e) => void saveOverride(e)} className="grid gap-3 rounded-xl border border-border bg-card p-5 sm:grid-cols-2 lg:grid-cols-5">
        <div className="sm:col-span-2 lg:col-span-5 flex items-center justify-between">
          <h3 className="text-sm font-bold">
            {editingOverride ? 'Edit Tenant-Specific Override' : 'Tenant-Specific Feature / Limit Override'}
          </h3>
          {editingOverride && (
            <button
              type="button"
              onClick={() => { setEditingOverride(false); setOvNotes(''); setOvLimit(''); }}
              className="text-xs font-semibold text-muted-foreground hover:underline"
            >
              Cancel edit
            </button>
          )}
        </div>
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
        <input type="number" min={0} value={ovLimit} onChange={(e) => setOvLimit(e.target.value)} placeholder="Custom cap (blank=inherit)" className="rounded-md border border-border bg-background px-3 py-2 font-mono text-xs" />
        <button
          type="submit"
          disabled={isBusy}
          aria-busy={busyKey === 'override:save'}
          className="inline-flex items-center justify-center gap-1.5 rounded-md bg-[#006B5C] px-4 py-2 text-xs font-semibold text-white hover:bg-[#00584B] disabled:opacity-60"
        >
          {busyKey === 'override:save' && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
          {busyKey === 'override:save' ? 'Saving...' : editingOverride ? 'Update Override' : 'Save Override'}
        </button>
        <input value={ovNotes} onChange={(e) => setOvNotes(e.target.value)} placeholder="Reason / approval note" className="sm:col-span-2 lg:col-span-5 rounded-md border border-border bg-background px-3 py-2 text-xs" />
      </form>

      {/* 4. Active Tenant Overrides List */}
      <div className="space-y-3 rounded-xl border border-border bg-card p-5">
        <h3 className="text-sm font-bold">Active Tenant Overrides ({overrides.length})</h3>
        {confirmDeleteOverride && (
          <ConfirmActionBar
            title={`Remove Override: ${confirmDeleteOverride.feature_key}`}
            description="The selected company will fall back to its active subscription plan's allocation for this feature."
            confirmLabel="Remove Override"
            busy={busyKey === `override:delete:${confirmDeleteOverride.tenant_id}:${confirmDeleteOverride.feature_key}`}
            onConfirm={() => void confirmDeleteTenantOverride()}
            onCancel={() => setConfirmDeleteOverride(null)}
          />
        )}
        <ul className="divide-y divide-border text-xs">
          {overrides.length === 0 ? (
            <li className="py-2 text-muted-foreground">No per-tenant overrides configured yet.</li>
          ) : (
            overrides.map((o) => {
              const tName = tenants.find((t) => t.id === o.tenant_id)?.name ?? o.tenant_id.slice(0, 8);
              return (
                <li key={`${o.tenant_id}:${o.feature_key}`} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                  <div>
                    <span className="font-semibold">{tName}</span> · <span className="font-mono">{o.feature_key}</span> →{' '}
                    <span className="font-semibold">{o.enabled === null ? 'inherit' : o.enabled ? 'FORCE ON' : 'FORCE OFF'}</span>
                    {o.limit_value !== null ? ` (cap ${o.limit_value})` : ''}
                    {o.notes && <p className="text-[11px] text-muted-foreground">Note: {o.notes}</p>}
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={isBusy}
                      aria-label={`Edit override ${o.feature_key}`}
                      onClick={() => {
                        setEditingOverride(true);
                        setOvTenantId(o.tenant_id);
                        setOvFeatureKey(o.feature_key);
                        setOvEnabled(o.enabled === null ? 'inherit' : o.enabled ? 'true' : 'false');
                        setOvLimit(o.limit_value === null ? '' : String(o.limit_value));
                        setOvNotes(o.notes ?? '');
                      }}
                      className="inline-flex items-center gap-1 rounded border border-border px-2 py-1 hover:bg-muted"
                    >
                      <Pencil className="h-3 w-3" aria-hidden="true" />Edit
                    </button>
                    <button
                      type="button"
                      disabled={isBusy}
                      aria-label={`Delete override ${o.feature_key}`}
                      onClick={() => setConfirmDeleteOverride(o)}
                      className="rounded border border-border p-1 text-[#BA1A1A] hover:bg-muted"
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  </div>
                </li>
              );
            })
          )}
        </ul>
      </div>
    </div>
  );
}
