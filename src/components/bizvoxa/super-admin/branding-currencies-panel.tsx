'use client';

import { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  Coins,
  Loader2,
  Palette,
  Plus,
  RefreshCw,
  RotateCcw,
  Star,
  Trash2,
} from 'lucide-react';
import { AdminFeedbackBanner, readApiJson, useAdminAction } from './admin-ui';
import { DEFAULT_BRAND_CONFIG, type BrandConfig } from '@/lib/branding/config';
import {
  formatMinorAmount,
  type GlobalCurrency,
  type GlobalPricingRules,
} from '@/lib/currency/global';
import { useGlobalConfig } from '@/components/bizvoxa/global-config-provider';
import { StatusPill } from './types';

export function BrandingCurrenciesPanel() {
  const { refreshGlobalConfig } = useGlobalConfig();
  const [brand, setBrand] = useState<BrandConfig>(DEFAULT_BRAND_CONFIG);
  const [rules, setRules] = useState<GlobalPricingRules>({
    allowUserCurrencySwitch: true,
    showCurrencyCode: false,
    conversionMode: 'explicit_only',
    taxDisplayNote: 'Pass-through Meta messaging, AI provider usage, and payment-gateway fees are billed separately.',
  });
  const [currencies, setCurrencies] = useState<GlobalCurrency[]>([]);
  const [confirmDeleteCode, setConfirmDeleteCode] = useState<string | null>(null);
  const { busyKey, isBusy, feedback, setFeedback, clearFeedback, runAction } = useAdminAction();

  // Add / edit currency form
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [symbol, setSymbol] = useState('');
  const [decimals, setDecimals] = useState('2');
  const [locale, setLocale] = useState('en-US');
  const [fxRate, setFxRate] = useState('');
  const [editingCode, setEditingCode] = useState<string | null>(null);

  const fetchAll = useCallback(async () => {
    const [bRes, cRes] = await Promise.all([
      fetch('/api/admin/branding', { cache: 'no-store' }),
      fetch('/api/admin/currencies', { cache: 'no-store' }),
    ]);
    const b = await readApiJson<{ brand: BrandConfig; pricingRules: GlobalPricingRules; error?: string }>(bRes, 'Could not load branding config');
    const c = await readApiJson<{ data?: GlobalCurrency[]; error?: string }>(cRes, 'Could not load currencies');
    setBrand(b.brand);
    setRules(b.pricingRules);
    setCurrencies(c.data ?? []);
  }, []);

  const load = useCallback(async () => {
    await runAction('refresh', 'Loading branding and currencies...', fetchAll, 'Branding & currencies refreshed.');
  }, [fetchAll, runAction]);

  useEffect(() => {
    let cancelled = false;
    async function init() {
      try {
        const [bRes, cRes] = await Promise.all([
          fetch('/api/admin/branding', { cache: 'no-store' }),
          fetch('/api/admin/currencies', { cache: 'no-store' }),
        ]);
        if (cancelled) return;
        const b = await readApiJson<{ brand: BrandConfig; pricingRules: GlobalPricingRules; error?: string }>(bRes, 'Could not load branding config');
        const c = await readApiJson<{ data?: GlobalCurrency[]; error?: string }>(cRes, 'Could not load currencies');
        if (!cancelled) {
          setBrand(b.brand);
          setRules(b.pricingRules);
          setCurrencies(c.data ?? []);
        }
      } catch (err) {
        if (!cancelled) setFeedback({ tone: 'err', text: err instanceof Error ? err.message : 'Failed to load branding & currencies.' });
      }
    }
    void init();
    return () => { cancelled = true; };
  }, [setFeedback]);

  async function saveBrand(e: React.FormEvent) {
    e.preventDefault();
    await runAction(
      'brand:save',
      'Saving global branding & logo settings...',
      async () => {
        const res = await fetch('/api/admin/branding', {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ brand }),
        });
        await readApiJson(res, 'Could not save branding');
        await refreshGlobalConfig();
      },
      'Global brand logo & identity updated across every screen!'
    );
  }

  async function saveRules(e: React.FormEvent) {
    e.preventDefault();
    await runAction(
      'rules:save',
      'Saving global pricing rules...',
      async () => {
        const res = await fetch('/api/admin/branding', {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ pricingRules: rules }),
        });
        await readApiJson(res, 'Could not save pricing rules');
        await refreshGlobalConfig();
      },
      'Global pricing rules saved.'
    );
  }

  async function saveCurrency(e: React.FormEvent) {
    e.preventDefault();
    const payload = {
      code: code.toUpperCase(),
      name,
      symbol,
      decimalDigits: Number(decimals),
      formatLocale: locale,
      exchangeRateToBase: fxRate.trim() === '' ? null : Number(fxRate),
    };
    const ok = await runAction(
      'currency:save',
      editingCode ? `Updating currency ${payload.code}...` : `Adding currency ${payload.code}...`,
      async () => {
        const res = await fetch('/api/admin/currencies', {
          method: editingCode ? 'PATCH' : 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(payload),
        });
        await readApiJson(res, 'Could not save currency');
        await fetchAll();
        await refreshGlobalConfig();
        return true;
      },
      `Currency ${payload.code} saved globally.`
    );
    if (ok) {
      setCode(''); setName(''); setSymbol(''); setDecimals('2'); setLocale('en-US'); setFxRate(''); setEditingCode(null);
    }
  }

  async function updateCurrency(curCode: string, patch: { isActive?: boolean; isDefault?: boolean }) {
    await runAction(
      `currency:update:${curCode}`,
      patch.isDefault ? `Setting ${curCode} as global default currency...` : `Updating ${curCode}...`,
      async () => {
        const res = await fetch('/api/admin/currencies', {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ code: curCode, ...patch }),
        });
        await readApiJson(res, 'Could not update currency');
        await fetchAll();
        await refreshGlobalConfig();
      },
      patch.isDefault
        ? `${curCode} is now the global default platform currency.`
        : `${curCode} availability updated.`
    );
  }

  async function deleteCurrency(curCode: string) {
    const ok = await runAction(
      `currency:delete:${curCode}`,
      `Deleting currency ${curCode}...`,
      async () => {
        const res = await fetch(`/api/admin/currencies?code=${encodeURIComponent(curCode)}`, { method: 'DELETE' });
        await readApiJson(res, 'Could not delete currency');
        await fetchAll();
        await refreshGlobalConfig();
        return true;
      },
      `Currency ${curCode} deleted.`
    );
    if (ok) setConfirmDeleteCode(null);
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 text-lg font-bold">
            <Coins className="h-5 w-5 text-[#006B5C]" aria-hidden="true" />
            Global Branding, Logo &amp; Multi-Currency Management
          </h2>
          <p className="mt-0.5 text-xs text-muted-foreground">
            Single source of truth for platform logos (icon &amp; full wordmark), active currencies, default currency, and global pricing rules.
          </p>
        </div>
        <button type="button" onClick={() => void load()} className="inline-flex items-center gap-1 rounded-lg border border-border bg-card px-3 py-1.5 text-xs font-medium hover:bg-muted">
          <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />Refresh
        </button>
      </div>

      <AdminFeedbackBanner feedback={feedback} onDismiss={clearFeedback} />

      {/* 1. Centralized Official Logo & Brand Identity */}
      <form onSubmit={(e) => void saveBrand(e)} className="grid gap-4 rounded-xl border border-border bg-card p-5 lg:grid-cols-12">
        <div className="lg:col-span-12 flex flex-wrap items-center justify-between gap-2">
          <h3 className="flex items-center gap-1.5 text-sm font-bold">
            <Palette className="h-4 w-4 text-[#006B5C]" aria-hidden="true" />
            Centralized Platform Logo &amp; Identity
          </h3>
          <button
            type="button"
            onClick={() => setBrand(DEFAULT_BRAND_CONFIG)}
            className="inline-flex items-center gap-1 rounded border border-border px-2.5 py-1 text-xs hover:bg-muted"
          >
            <RotateCcw className="h-3 w-3" aria-hidden="true" />Reset to approved defaults
          </button>
        </div>

        <div className="lg:col-span-4 grid grid-cols-2 gap-3 rounded-xl border border-border bg-background p-4">
          <div className="flex flex-col items-center justify-center rounded-lg border border-border/60 bg-card p-3">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={brand.iconUrl} alt="Icon logo preview" className="h-10 w-10 object-contain" />
            <span className="mt-2 text-[11px] font-medium text-muted-foreground">Icon-only format</span>
          </div>
          <div className="flex flex-col items-center justify-center rounded-lg border border-border/60 bg-card p-3">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={brand.fullLogoUrl} alt="Full logo preview" className="h-8 w-auto max-w-full object-contain" />
            <span className="mt-2 text-[11px] font-medium text-muted-foreground">Icon + name format</span>
          </div>
        </div>

        <div className="lg:col-span-8 grid gap-3 sm:grid-cols-2">
          <label className="text-xs font-medium">
            Platform Name
            <input required value={brand.brandName} onChange={(e) => setBrand({ ...brand, brandName: e.target.value })} className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-xs" />
          </label>
          <label className="text-xs font-medium">
            Tagline
            <input required value={brand.tagline} onChange={(e) => setBrand({ ...brand, tagline: e.target.value })} className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-xs" />
          </label>
          <label className="text-xs font-medium">
            Icon-Only Logo URL (/brand/... or https://)
            <input required value={brand.iconUrl} onChange={(e) => setBrand({ ...brand, iconUrl: e.target.value })} className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 font-mono text-xs" />
          </label>
          <label className="text-xs font-medium">
            Full Logo URL (Icon + Name)
            <input required value={brand.fullLogoUrl} onChange={(e) => setBrand({ ...brand, fullLogoUrl: e.target.value })} className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 font-mono text-xs" />
          </label>
          <div className="sm:col-span-2 flex justify-end">
            <button type="submit" disabled={isBusy} className="inline-flex items-center gap-1.5 rounded-md bg-[#006B5C] px-4 py-2 text-xs font-semibold text-white disabled:opacity-60">
              {busyKey === 'brand:save' && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
              {busyKey === 'brand:save' ? 'Saving Branding...' : 'Save Global Branding'}
            </button>
          </div>
        </div>
      </form>

      {/* 2. Global Multi-Currency CRUD */}
      <div className="space-y-4">
        <form onSubmit={(e) => void saveCurrency(e)} className="grid gap-3 rounded-xl border border-border bg-card p-5 sm:grid-cols-2 lg:grid-cols-6">
          <h3 className="sm:col-span-2 lg:col-span-6 flex items-center gap-1.5 text-sm font-bold">
            <Plus className="h-4 w-4 text-[#006B5C]" aria-hidden="true" />
            {editingCode ? `Edit Currency: ${editingCode}` : 'Add New Supported Currency'}
          </h3>
          <input required disabled={Boolean(editingCode)} maxLength={3} value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} placeholder="ISO (e.g. CHF)" aria-label="Currency ISO code" className="rounded-md border border-border bg-background px-3 py-2 font-mono text-xs disabled:opacity-60" />
          <input required value={name} onChange={(e) => setName(e.target.value)} placeholder="Name (Swiss Franc)" aria-label="Currency name" className="rounded-md border border-border bg-background px-3 py-2 text-xs" />
          <input required maxLength={8} value={symbol} onChange={(e) => setSymbol(e.target.value)} placeholder="Symbol (Fr)" aria-label="Currency symbol" className="rounded-md border border-border bg-background px-3 py-2 font-mono text-xs" />
          <input required type="number" min={0} max={4} value={decimals} onChange={(e) => setDecimals(e.target.value)} placeholder="Decimals (2)" aria-label="Decimal digits" className="rounded-md border border-border bg-background px-3 py-2 font-mono text-xs" />
          <input required value={locale} onChange={(e) => setLocale(e.target.value)} placeholder="Locale (en-US)" aria-label="Format locale" className="rounded-md border border-border bg-background px-3 py-2 font-mono text-xs" />
          <input type="number" step="0.000001" min="0" value={fxRate} onChange={(e) => setFxRate(e.target.value)} placeholder="Optional FX ref" aria-label="Optional reference FX rate" className="rounded-md border border-border bg-background px-3 py-2 font-mono text-xs" />
          <div className="sm:col-span-2 lg:col-span-6 flex items-center justify-between gap-2">
            <p className="text-[11px] text-muted-foreground">
              Note: Reference FX rates never auto-convert real payment charges or mutate historical financial records.
            </p>
            <div className="flex gap-2">
              {editingCode && (
                <button type="button" onClick={() => { setEditingCode(null); setCode(''); setName(''); setSymbol(''); setDecimals('2'); setLocale('en-US'); setFxRate(''); }} className="rounded-md border border-border px-3 py-1.5 text-xs">Cancel</button>
              )}
              <button type="submit" className="rounded-md bg-[#006B5C] px-4 py-1.5 text-xs font-semibold text-white">
                {editingCode ? 'Update Currency' : 'Add Currency'}
              </button>
            </div>
          </div>
        </form>

        <div className="overflow-x-auto rounded-xl border border-border bg-card" tabIndex={0} aria-label="Supported platform currencies table">
          <table className="w-full min-w-[780px] text-left text-xs">
            <thead className="border-b border-border bg-muted/40 uppercase text-muted-foreground">
              <tr>
                <th className="px-4 py-2.5">Currency</th>
                <th className="px-4 py-2.5">Sample Format</th>
                <th className="px-4 py-2.5">Precision / Locale</th>
                <th className="px-4 py-2.5">FX Ref</th>
                <th className="px-4 py-2.5">Status</th>
                <th className="px-4 py-2.5">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border/60">
              {currencies.map((c) => (
                <tr key={c.code}>
                  <td className="px-4 py-2.5">
                    <p className="font-mono font-bold text-foreground">
                      {c.code} ({c.symbol}){' '}
                      {c.isDefault && (
                        <span className="ml-1 inline-flex items-center gap-0.5 rounded-full bg-[#E6F4EE] px-2 py-0.5 text-[10px] font-semibold text-[#00473D]">
                          <Star className="h-2.5 w-2.5" aria-hidden="true" />Default
                        </span>
                      )}
                    </p>
                    <p className="text-[11px] text-muted-foreground">{c.name}</p>
                  </td>
                  <td className="px-4 py-2.5 font-mono">
                    {formatMinorAmount(123456, c.code, currencies)}
                  </td>
                  <td className="px-4 py-2.5 font-mono text-muted-foreground">
                    {c.decimalDigits} dec · {c.formatLocale}
                  </td>
                  <td className="px-4 py-2.5 font-mono text-muted-foreground">
                    {c.exchangeRateToBase ?? '—'}
                  </td>
                  <td className="px-4 py-2.5">
                    <StatusPill status={c.isActive ? 'active' : 'disabled'} />
                  </td>
                  <td className="px-4 py-2.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          setEditingCode(c.code);
                          setCode(c.code);
                          setName(c.name);
                          setSymbol(c.symbol);
                          setDecimals(String(c.decimalDigits));
                          setLocale(c.formatLocale);
                          setFxRate(c.exchangeRateToBase ? String(c.exchangeRateToBase) : '');
                        }}
                        className="rounded border border-border px-2 py-1 hover:bg-muted"
                      >
                        Edit
                      </button>
                      {!c.isDefault && (
                        <>
                          <button
                            type="button"
                            onClick={() => void updateCurrency(c.code, { isDefault: true })}
                            className="inline-flex items-center gap-1 rounded border border-border px-2 py-1 hover:bg-muted"
                          >
                            <CheckCircle2 className="h-3 w-3 text-[#006B5C]" aria-hidden="true" />Set Default
                          </button>
                          <button
                            type="button"
                            onClick={() => void updateCurrency(c.code, { isActive: !c.isActive })}
                            className="rounded border border-border px-2 py-1 hover:bg-muted"
                          >
                            {c.isActive ? 'Deactivate' : 'Activate'}
                          </button>
                          {confirmDeleteCode === c.code ? (
                            <>
                              <button type="button" onClick={() => void deleteCurrency(c.code)} className="rounded bg-[#BA1A1A] px-2 py-1 text-white">Confirm</button>
                              <button type="button" onClick={() => setConfirmDeleteCode(null)} className="rounded border border-border px-2 py-1">Cancel</button>
                            </>
                          ) : (
                            <button type="button" aria-label={`Delete currency ${c.code}`} onClick={() => setConfirmDeleteCode(c.code)} className="rounded border border-border p-1 text-[#BA1A1A] hover:bg-muted">
                              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                            </button>
                          )}
                        </>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* 3. Global Pricing Rules */}
      <form onSubmit={(e) => void saveRules(e)} className="grid gap-3 rounded-xl border border-border bg-card p-5 sm:grid-cols-2">
        <h3 className="sm:col-span-2 text-sm font-bold">Global Pricing &amp; Display Rules</h3>
        <label className="inline-flex items-center gap-2 text-xs">
          <input
            type="checkbox"
            checked={rules.allowUserCurrencySwitch}
            onChange={(e) => setRules({ ...rules, allowUserCurrencySwitch: e.target.checked })}
          />
          Allow users &amp; visitors to switch between active currencies
        </label>
        <label className="inline-flex items-center gap-2 text-xs">
          <input
            type="checkbox"
            checked={rules.showCurrencyCode}
            onChange={(e) => setRules({ ...rules, showCurrencyCode: e.target.checked })}
          />
          Always display ISO currency code alongside symbol (e.g. $29.00 USD)
        </label>
        <label className="text-xs font-medium">
          Conversion Mode
          <select
            value={rules.conversionMode}
            onChange={(e) => setRules({ ...rules, conversionMode: e.target.value as 'explicit_only' | 'reference_estimate' })}
            className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-xs"
          >
            <option value="explicit_only">Explicit prices per currency only (Safest / Default)</option>
            <option value="reference_estimate">Reference estimate note (explicit price still required at checkout)</option>
          </select>
        </label>
        <label className="text-xs font-medium">
          Global Pass-Through / Tax Disclosure Note
          <input
            value={rules.taxDisplayNote}
            onChange={(e) => setRules({ ...rules, taxDisplayNote: e.target.value })}
            className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-xs"
          />
        </label>
        <div className="sm:col-span-2 flex justify-end">
          <button type="submit" disabled={isBusy} className="inline-flex items-center gap-1.5 rounded-md bg-[#101828] px-4 py-2 text-xs font-semibold text-white disabled:opacity-60">
            {busyKey === 'rules:save' && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
            {busyKey === 'rules:save' ? 'Saving Rules...' : 'Save Pricing Rules'}
          </button>
        </div>
      </form>
    </div>
  );
}
